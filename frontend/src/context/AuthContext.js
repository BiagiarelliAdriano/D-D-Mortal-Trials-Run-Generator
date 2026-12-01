import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { getDeviceFingerprint } from '../utils/deviceFingerprint';
import API_BASE_URL from '../config';

const AuthContext = createContext();
const AUTH_CHECK_RETRY_BASE_MS = 15000;
const AUTH_CHECK_RETRY_MAX_MS = 60000;
const AUTH_REQUEST_TIMEOUT_MS = 20000;
const ACCESS_TOKEN_REFRESH_MS = 6 * 24 * 60 * 60 * 1000;
const REFRESH_ON_RETURN_MS = 60 * 60 * 1000;

export const useAuth = () => useContext(AuthContext);

const readStoredUser = (storage) => {
    const storedUser = storage.getItem('auth_user');
    if (!storedUser) return null;

    try {
        return JSON.parse(storedUser);
    } catch (error) {
        console.error('Stored authentication profile is invalid:', error);
        storage.removeItem('auth_user');
        return null;
    }
};

const readStoredAuth = () => {
    // A tab keeps its own profile session; local storage only seeds new tabs.
    const sessionToken = sessionStorage.getItem('token');
    const localToken = localStorage.getItem('token');
    const token = sessionToken || localToken;
    let refreshToken = sessionStorage.getItem('refresh_token');
    let user = readStoredUser(sessionStorage);

    if (sessionToken && sessionToken === localToken) {
        refreshToken = refreshToken || localStorage.getItem('refresh_token');
        user = user || readStoredUser(localStorage);
    } else if (!sessionToken && localToken) {
        refreshToken = localStorage.getItem('refresh_token');
        user = readStoredUser(localStorage);
    }

    if (token) {
        sessionStorage.setItem('token', token);
        if (refreshToken) {
            sessionStorage.setItem('refresh_token', refreshToken);
        }
        if (user) {
            sessionStorage.setItem('auth_user', JSON.stringify(user));
        }
    }

    return { token, refreshToken, user };
};

export const AuthProvider = ({ children }) => {
    const [initialAuth] = useState(readStoredAuth);
    const [user, setUser] = useState(initialAuth.user);
    const [hasUnlimitedAccess, setHasUnlimitedAccess] = useState(
        Boolean(initialAuth.user?.has_unlimited_access)
    );
    const [autoSaveGeneratedRuns, setAutoSaveGeneratedRuns] = useState(false);
    const [token, setToken] = useState(initialAuth.token);
    const [refreshToken, setRefreshToken] = useState(initialAuth.refreshToken);
    const [loading, setLoading] = useState(Boolean(initialAuth.token));
    const generationRef = useRef(0);
    const refreshInProgressRef = useRef(false);
    const retryTimerRef = useRef(null);
    const retryCountRef = useRef(0);
    const lastRefreshAtRef = useRef(0);
    const verifyTokenRef = useRef(null);

    const clearRetryTimer = useCallback(() => {
        if (retryTimerRef.current) {
            window.clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
        }
    }, []);

    const loadAutoSavePreference = useCallback(async (currentToken) => {
        try {
            const response = await fetch(
                `${API_BASE_URL}/api/user/auto-save-generated-runs`,
                {
                    headers: {
                        'Authorization': `Bearer ${currentToken}`
                    }
                }
            );
            if (response.ok) {
                const data = await response.json();
                setAutoSaveGeneratedRuns(data.auto_save_generated_runs);
            }
        } catch (error) {
            console.error('Failed to load auto-save preference:', error);
        }
    }, []);

    const toggleAutoSaveGeneratedRuns = async () => {
        if (!token) return;
        const newValue = !autoSaveGeneratedRuns;
        try {
            const response = await fetch(
                `${API_BASE_URL}/api/user/auto-save-generated-runs`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        auto_save_generated_runs: newValue
                    })
                }
            );
            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to update auto-save preference');
            }
            setAutoSaveGeneratedRuns(data.auto_save_generated_runs);
        } catch (error) {
            console.error('Failed to update auto-save preference:', error);
            throw error;
        }
    };

    const verifyToken = useCallback(async (
        currentToken,
        currentRefreshToken,
        generation = generationRef.current
    ) => {
        if (refreshInProgressRef.current) return;
        refreshInProgressRef.current = true;

        const scheduleRetry = () => {
            if (generation !== generationRef.current) return;
            clearRetryTimer();
            const delay = Math.min(
                AUTH_CHECK_RETRY_BASE_MS * (2 ** retryCountRef.current),
                AUTH_CHECK_RETRY_MAX_MS
            );
            retryCountRef.current += 1;
            retryTimerRef.current = window.setTimeout(() => {
                if (generation === generationRef.current) {
                    verifyTokenRef.current?.(
                        currentToken,
                        currentRefreshToken,
                        generation
                    );
                }
            }, delay);
        };

        try {
            const isRefreshRequest = Boolean(currentRefreshToken);
            const controller = new AbortController();
            const requestTimeout = window.setTimeout(
                () => controller.abort(),
                AUTH_REQUEST_TIMEOUT_MS
            );
            let response;
            try {
                response = await fetch(
                    isRefreshRequest
                        ? `${API_BASE_URL}/api/auth/refresh`
                        : `${API_BASE_URL}/api/auth/verify`,
                    {
                        method: isRefreshRequest ? 'POST' : 'GET',
                        headers: {
                            'Authorization': `Bearer ${currentRefreshToken || currentToken}`
                        },
                        signal: controller.signal
                    }
                );
            } finally {
                window.clearTimeout(requestTimeout);
            }

            if (generation !== generationRef.current) return;

            if (
                response.status === 401
                || response.status === 422
                || (!isRefreshRequest && response.status === 404)
            ) {
                clearRetryTimer();
                const expiredUser = user || initialAuth.user;
                if (expiredUser?.username) {
                    localStorage.setItem(`needs_reauth:${encodeURIComponent(expiredUser.username)}`, 'true');
                } else {
                    localStorage.setItem('needs_reauth', 'true');
                }

                const localToken = localStorage.getItem('token');
                const localRefreshToken = localStorage.getItem('refresh_token');
                const matchesRememberedProfile = (
                    (currentRefreshToken && localRefreshToken === currentRefreshToken)
                    || (currentToken && localToken === currentToken)
                );
                if (matchesRememberedProfile) {
                    localStorage.removeItem('token');
                    localStorage.removeItem('refresh_token');
                    localStorage.removeItem('auth_user');
                }
                sessionStorage.removeItem('token');
                sessionStorage.removeItem('refresh_token');
                sessionStorage.removeItem('auth_user');
                setToken(null);
                setRefreshToken(null);
                setUser(null);
                setHasUnlimitedAccess(false);
                setAutoSaveGeneratedRuns(false);
                setLoading(false);
                return;
            }

            if (!response.ok) {
                console.error(`Authentication refresh failed with status ${response.status}; keeping the current session and retrying.`);
                scheduleRetry();
                return;
            }

            const data = await response.json();
            if (!data.token || !data.refresh_token || !data.user) {
                console.error('Authentication refresh response was missing required session data.');
                scheduleRetry();
                return;
            }

            if (generation !== generationRef.current) return;

            sessionStorage.setItem('token', data.token);
            sessionStorage.setItem('refresh_token', data.refresh_token);
            sessionStorage.setItem('auth_user', JSON.stringify(data.user));

            const rememberedRefreshToken = localStorage.getItem('refresh_token');
            const rememberedAccessToken = localStorage.getItem('token');
            // Do not let a background tab replace another tab's last-logged-in profile.
            if (
                (currentRefreshToken && rememberedRefreshToken === currentRefreshToken)
                || (!currentRefreshToken && currentToken && rememberedAccessToken === currentToken)
            ) {
                localStorage.setItem('token', data.token);
                localStorage.setItem('refresh_token', data.refresh_token);
                localStorage.setItem('auth_user', JSON.stringify(data.user));
            }

            setToken(data.token);
            setRefreshToken(data.refresh_token);
            setUser(data.user);
            setHasUnlimitedAccess(Boolean(data.user.has_unlimited_access));
            setLoading(false);
            lastRefreshAtRef.current = Date.now();
            retryCountRef.current = 0;
            clearRetryTimer();
            localStorage.removeItem(`needs_reauth:${encodeURIComponent(data.user.username)}`);
            refreshInProgressRef.current = false;

            try {
                const accessResponse = await fetch(`${API_BASE_URL}/api/auth/access-status`, {
                    headers: {
                        'Authorization': `Bearer ${data.token}`
                    }
                });
                if (accessResponse.ok) {
                    const accessData = await accessResponse.json();
                    setHasUnlimitedAccess(accessData.has_unlimited_access);
                }
            } catch (error) {
                console.error('Failed to refresh account access status:', error);
            }
            await loadAutoSavePreference(data.token);
        } catch (error) {
            if (generation === generationRef.current) {
                console.error('Authentication refresh could not reach the server; keeping the current session and retrying:', error);
                scheduleRetry();
            }
        } finally {
            refreshInProgressRef.current = false;
        }
    }, [clearRetryTimer, initialAuth.user, loadAutoSavePreference, user]);

    verifyTokenRef.current = verifyToken;

    useEffect(() => {
        if (!loading) return;
        if (token) {
            verifyToken(token, refreshToken);
        } else {
            setLoading(false);
        }
    }, [loading, refreshToken, token, verifyToken]);

    useEffect(() => {
        if (!token || !refreshToken || loading) return undefined;
        const timer = window.setTimeout(() => {
            verifyToken(token, refreshToken);
        }, ACCESS_TOKEN_REFRESH_MS);
        return () => window.clearTimeout(timer);
    }, [loading, refreshToken, token, verifyToken]);

    useEffect(() => {
        const refreshOnReturn = () => {
            if (
                document.visibilityState === 'visible'
                && token
                && refreshToken
                && !loading
                && Date.now() - lastRefreshAtRef.current >= REFRESH_ON_RETURN_MS
            ) {
                verifyToken(token, refreshToken);
            }
        };

        document.addEventListener('visibilitychange', refreshOnReturn);
        return () => document.removeEventListener('visibilitychange', refreshOnReturn);
    }, [loading, refreshToken, token, verifyToken]);

    const login = (newToken, userData, newRefreshToken) => {
        generationRef.current += 1;
        clearRetryTimer();
        retryCountRef.current = 0;
        lastRefreshAtRef.current = Date.now();
        setToken(newToken);
        setRefreshToken(newRefreshToken || null);
        setUser(userData);
        setHasUnlimitedAccess(Boolean(userData?.has_unlimited_access));
        setLoading(!newRefreshToken);
        sessionStorage.setItem('token', newToken);
        sessionStorage.setItem('auth_user', JSON.stringify(userData));
        if (newRefreshToken) {
            sessionStorage.setItem('refresh_token', newRefreshToken);
        } else {
            sessionStorage.removeItem('refresh_token');
        }
        localStorage.setItem('token', newToken);
        localStorage.setItem('auth_user', JSON.stringify(userData));
        if (newRefreshToken) {
            localStorage.setItem('refresh_token', newRefreshToken);
        } else {
            localStorage.removeItem('refresh_token');
        }
        localStorage.setItem('device_fingerprint', getDeviceFingerprint());
        localStorage.removeItem('needs_reauth');
        if (userData?.username) {
            localStorage.removeItem(`needs_reauth:${encodeURIComponent(userData.username)}`);
        }
    };

    const logout = useCallback(() => {
        generationRef.current += 1;
        clearRetryTimer();
        retryCountRef.current = 0;
        const currentUser = user;
        const currentToken = token;
        const currentRefreshToken = refreshToken;
        const localToken = localStorage.getItem('token');
        const localRefreshToken = localStorage.getItem('refresh_token');

        setToken(null);
        setRefreshToken(null);
        setUser(null);
        setHasUnlimitedAccess(false);
        setAutoSaveGeneratedRuns(false);
        sessionStorage.removeItem('token');
        sessionStorage.removeItem('refresh_token');
        sessionStorage.removeItem('auth_user');

        if (
            (currentRefreshToken && localRefreshToken === currentRefreshToken)
            || (currentToken && localToken === currentToken)
        ) {
            localStorage.removeItem('token');
            localStorage.removeItem('refresh_token');
            localStorage.removeItem('auth_user');
        }
        if (currentUser?.username) {
            localStorage.removeItem(`needs_reauth:${encodeURIComponent(currentUser.username)}`);
        }
    }, [clearRetryTimer, refreshToken, token, user]);

    const requestRecovery = async (username, requestType, discordId) => {
        const response = await fetch(`${API_BASE_URL}/api/auth/recovery-request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, request_type: requestType, discord_id: discordId })
        });
        return await response.json();
    };

    const getRecoveryRequests = async (masterKey) => {
        const response = await fetch(`${API_BASE_URL}/api/admin/recovery-requests`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({ master_key: masterKey })
        });
        return await response.json();
    };

    const resolveRecovery = async (requestId, action, masterKey, extraData = {}) => {
        const response = await fetch(`${API_BASE_URL}/api/admin/recovery-resolve`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({
                request_id: requestId,
                action,
                master_key: masterKey,
                ...extraData
            })
        });
        return await response.json();
    };

    const value = {
        user,
        token,
        loading,
        hasUnlimitedAccess,
        autoSaveGeneratedRuns,
        toggleAutoSaveGeneratedRuns,
        patreonConnected: user?.patreon_connected || false,
        patreonTier: user?.patreon_tier || null,
        login,
        logout,
        isAdmin: user?.is_admin || false,
        requestRecovery,
        getRecoveryRequests,
        resolveRecovery
    };

    return (
        <AuthContext.Provider value={value}>
            {loading ? (
                <div role="status" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: '#e0d8e8', background: '#0d0614' }}>
                    Restoring your sign-in...
                </div>
            ) : children}
        </AuthContext.Provider>
    );
};
