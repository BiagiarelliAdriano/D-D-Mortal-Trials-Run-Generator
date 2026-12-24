import React from 'react';
import { useLocation } from 'react-router-dom';
import '../../styles/SocialBar.css';

const SocialBar = () => {
    const isHome = useLocation().pathname === '/';
    const labels = isHome ? ['Information', 'Discord', 'Patreon', 'Report'] : [null, null, null, null];
    return (
        <div className="global-social-bar">
            <button
                onClick={() => window.open('/informations', '_blank')}
                className={`social-icon information${isHome ? ' has-label' : ''}`}
                title="The Mortal Trials Information"
            >
                <i className="fa-solid fa-circle-info"></i>
                {labels[0] && <span className="social-label">{labels[0]}</span>}
            </button>
            <a 
                href="https://discord.gg/CmNqX7Mrtp" 
                target="_blank" 
                rel="noopener noreferrer" 
                className={`social-icon discord${isHome ? ' has-label' : ''}`}
                title="Join our Discord"
            >
                <i className="fa-brands fa-discord"></i>
                {labels[1] && <span className="social-label">{labels[1]}</span>}
            </a>
            <a 
                href="https://www.patreon.com/c/TheMortalTrials" 
                target="_blank" 
                rel="noopener noreferrer" 
                className={`social-icon patreon${isHome ? ' has-label' : ''}`}
                title="Support us on Patreon"
            >
                <i className="fa-brands fa-patreon"></i>
                {labels[2] && <span className="social-label">{labels[2]}</span>}
            </a>
            <button 
                onClick={() => window.open('/report', '_blank')}
                className={`social-icon bug-report${isHome ? ' has-label' : ''}`}
                title="Report Feedback or a Bug"
            >
                <i className="fa-solid fa-bug"></i>
                {labels[3] && <span className="social-label">{labels[3]}</span>}
            </button>

        </div>
    );
};

export default SocialBar;
