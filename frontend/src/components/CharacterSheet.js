import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Responsive, WidthProvider } from "react-grid-layout/legacy";
import { useAuth } from "../context/AuthContext";
import { useNotification } from "../context/NotificationContext";

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "../styles/CharacterSheet.css";
import "../styles/LevelUpPreview.css";
import RestOverlay from './RestOverlay';
import StatModifierOverlay from './StatModifierOverlay';
import LevelUpOverlay from "./LevelUpOverlay";
import NotesWidget from "./NotesWidget";
import BackToTop from "./common/BackToTop";
import API_BASE_URL from "../config";
import { resolveSpeciesFeature } from "../utils/species";
import { buildSpellAvailabilityQuery } from "../utils/spellAvailability";
import { checkFeatPrerequisites } from "../utils/featPrerequisites";
import {
    featureGrantsAdvantage,
    resolveFeatureAdvantageSources,
    consumeFeatureRestChoiceChange,
    grantFeatureRestChoiceChanges,
    resolveFeatureActivation,
    resolveFeatureArmorClass,
    resolveFeatureDamageBonuses,
    resolveFeatureDefenses,
    resolveFeatureChoiceLimit,
    resolveFeatureRestChoiceChange,
    resolveScalingValue
} from "./FeatureAutomation";

const ResponsiveGridLayout = WidthProvider(Responsive);

// Helper functions and constants
const calculateModifier = (score) => {
    return Math.floor((score - 10) / 2);
};

const proficiencyBonus = (level) => {
    if (level >= 17) return 6;
    if (level >= 13) return 5;
    if (level >= 9) return 4;
    if (level >= 5) return 3;
    return 2;
};

const evaluateArithmeticExpression = (expression) => {
    const input = expression.trim();
    const tokens = [];
    const tokenPattern = /\s*(\d+(?:\.\d*)?|\.\d+|[()+\-*/])/y;
    let offset = 0;

    while (offset < input.length) {
        tokenPattern.lastIndex = offset;
        const match = tokenPattern.exec(input);
        if (!match) throw new Error("Invalid arithmetic expression");
        tokens.push(match[1]);
        offset = tokenPattern.lastIndex;
    }

    let position = 0;
    const parseExpression = () => {
        let value = parseTerm();
        while (tokens[position] === "+" || tokens[position] === "-") {
            const operator = tokens[position++];
            const right = parseTerm();
            value = operator === "+" ? value + right : value - right;
        }
        return value;
    };
    const parseTerm = () => {
        let value = parsePrimary();
        while (tokens[position] === "*" || tokens[position] === "/") {
            const operator = tokens[position++];
            const right = parsePrimary();
            if (operator === "/" && right === 0) {
                throw new Error("Division by zero");
            }
            value = operator === "*" ? value * right : value / right;
        }
        return value;
    };
    const parsePrimary = () => {
        if (tokens[position] === "+" || tokens[position] === "-") {
            const operator = tokens[position++];
            const value = parsePrimary();
            return operator === "-" ? -value : value;
        }
        if (tokens[position] === "(") {
            position++;
            const value = parseExpression();
            if (tokens[position++] !== ")") {
                throw new Error("Invalid arithmetic expression");
            }
            return value;
        }

        const token = tokens[position++];
        if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) {
            throw new Error("Invalid arithmetic expression");
        }
        return Number(token);
    };

    if (!tokens.length) throw new Error("Invalid arithmetic expression");
    const result = parseExpression();
    if (position !== tokens.length || !Number.isFinite(result)) {
        throw new Error("Invalid arithmetic expression");
    }
    return result;
};

const normalizeTemporaryHp = (value) => (
    Number.isFinite(value)
        ? Math.min(999, Math.max(0, Math.floor(value)))
        : 0
);

const normalizeDeathSaveCount = (value) => {
    const count = Number(value);
    return Number.isFinite(count)
        ? Math.min(3, Math.max(0, Math.floor(count)))
        : 0;
};

const XP_THRESHOLDS = {
    1: 0, 2: 300, 3: 900, 4: 2700, 5: 6500,
    6: 14000, 7: 23000, 8: 34000, 9: 48000, 10: 64000,
    11: 85000, 12: 100000, 13: 120000, 14: 140000, 15: 165000,
    16: 195000, 17: 225000, 18: 265000, 19: 305000, 20: 355000
};

const SCROLL_SPELL_LEVELS_BY_RARITY = {
    common: [0, 1],
    uncommon: [2, 3],
    rare: [4, 5],
    "very rare": [6, 7, 8],
    legendary: [9]
};

const ENSPELLED_SPELL_LEVELS_BY_RARITY = {
    uncommon: [0, 1],
    rare: [2, 3],
    "very rare": [4, 5],
    legendary: [6, 7, 8]
};

const getInventorySpellItemDetails = (item, armorRules = {}) => {
    const name = item?.name || "";
    const scrollMatch = name.match(/^Spell Scroll (Cantrip|Level \d+)(?: (.+))?$/i);
    if (scrollMatch) {
        const parsedSpellLevel = scrollMatch[1].toLowerCase() === "cantrip"
            ? 0
            : Number(scrollMatch[1].match(/\d+/)?.[0]);
        const storedSpellLevel = item.spell_level === null || item.spell_level === undefined || item.spell_level === ""
            ? NaN
            : Number(item.spell_level);
        const spellLevel = Number.isInteger(storedSpellLevel)
            ? storedSpellLevel
            : parsedSpellLevel;
        return {
            type: "scroll",
            levels: Number.isInteger(spellLevel)
                ? [spellLevel]
                : SCROLL_SPELL_LEVELS_BY_RARITY[item.rarity?.toLowerCase()] || [],
            spellName: item.spell || scrollMatch[2] || "",
            spellLevel
        };
    }

    if (!/^Enspelled /i.test(name)) return null;
    const spellMatch = name.match(/^Enspelled (.+?) (Cantrip|Level \d+)(?: (.+))?$/i);
    const genericMatch = name.match(/^Enspelled (.+)$/i);
    const baseItem = item.base_item || spellMatch?.[1] || genericMatch?.[1] || "";
    const allowedLevels = ENSPELLED_SPELL_LEVELS_BY_RARITY[item.rarity?.toLowerCase()] || [0];
    const parsedSpellLevel = spellMatch
        ? spellMatch[2].toLowerCase() === "cantrip"
            ? 0
            : Number(spellMatch[2].match(/\d+/)?.[0])
        : null;
    const storedSpellLevel = item.spell_level === null || item.spell_level === undefined || item.spell_level === ""
        ? NaN
        : Number(item.spell_level);
    const spellLevel = Number.isInteger(storedSpellLevel)
        ? storedSpellLevel
        : parsedSpellLevel;
    const itemCategory = (item.category || "").toLowerCase();
    const isArmor = itemCategory === "armor" || Boolean(armorRules[baseItem]) ||
        /^Enspelled .+ Armor(?: |$)/i.test(name);
    const isWeapon = itemCategory === "weapon" || (!isArmor && !/Enspelled Staff/i.test(name));

    return {
        type: isArmor ? "armor" : isWeapon ? "weapon" : "staff",
        baseItem,
        levels: Number.isInteger(spellLevel) ? [spellLevel] : allowedLevels,
        spellName: item.spell || spellMatch?.[3] || "",
        spellLevel
    };
};

// --- Helper Utilities ---

/**
 * Renders comparison details for Ability Score Improvements and warnings for unmet prerequisites.
 */
const PreviewChoiceDetails = ({
    feature,
    choice,
    character,
    level,
    classRules,
    allClassRules,
    ruleOptions
}) => {
    if (!choice) return null;

    const choiceName = typeof choice === 'string' ? choice : (choice.name || choice.id);
    const result = [];

    // 0. Special Handling for "Feat" option in ASI list
    if (choiceName === 'Feat') {
        result.push(<div key="feat-inst" className="preview-choice-instruction">Select a specific feat from the choice menu.</div>);
    }


    // 1. ASI Comparison Display
    const abilities = ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"];
    if (abilities.includes(choiceName)) {
        const key = choiceName.toLowerCase();
        const currentScore = character.data?.abilities?.[key] || 10;
        const currentMod = Math.floor((currentScore - 10) / 2);

        // Typically ASI is +2 or two +1s. For simplicity in preview, assume +2 if chosen
        const newScore = currentScore + 2;
        const newMod = Math.floor((newScore - 10) / 2);

        result.push(
            <div key="asi" className="asi-preview-comparison">
                <span className="comparison-label">{choiceName}:</span>
                <span className="comparison-val">{currentScore} ({currentMod >= 0 ? '+' : ''}{currentMod})</span>
                <span className="comparison-arrow">→</span>
                <span className="comparison-val highlight">{newScore} ({newMod >= 0 ? '+' : ''}{newMod})</span>
            </div>
        );
    }

    // 2. Feat Prerequisite Checking
    if (typeof choice === 'object' && choice.prerequisite) {
        const warning = checkFeatPrerequisites(
            choice.prerequisite, character, level, classRules, allClassRules, ruleOptions
        );
        if (warning) {

            result.push(
                <div key="warning" className="prereq-warning-box">
                    <div className="warning-header">
                        <i className="fa-solid fa-circle-exclamation"></i>
                        <span>PREREQUISITE NOT MET</span>
                    </div>
                    <p>Normally, you would not be able to choose this because: <strong>{warning}</strong></p>
                </div>
            );
        }
    }

    return result.length > 0 ? <div className="preview-extra-info">{result}</div> : null;
};

/**
 * Simple processor to handle **bold** or *bold* text in descriptions.
 * Returns an array of React elements/strings.
 */
const processRichText = (text) => {
    if (typeof text !== 'string' || !text) return text;
    const parts = text.split(/(\*\*.*?\*\*|\*.*?\*)/g);
    return parts.map((part, i) => {
        if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('*') && part.endsWith('*'))) {
            const clean = part.replace(/^\*\*?|\*\*?$/g, '');
            return <strong key={i}>{clean}</strong>;
        }
        return part;
    });
};

/**
 * Calculates attack statistics for a weapon or unarmed strike.
 */
const calculateAttack = (name, abilities, profBonus, features = [], level = 1, weaponRules = {}) => {
    const data = weaponRules[name] || { damage: "???", type: "Unknown", properties: [], reach: "5ft" };
    const strMod = calculateModifier(abilities.strength || 10);
    const dexMod = calculateModifier(abilities.dexterity || 10);

    let toHitMod = strMod;
    let damageMod = strMod;
    let reach = data.reach || data.range || "5ft";

    const isFinesse = data.properties.includes("Finesse");
    const isRanged = data.properties.includes("Ammunition") || data.properties.includes("Range");

    let usedStrForDamage = false;

    if (isRanged) {
        toHitMod = dexMod;
        damageMod = dexMod;
    } else if (isFinesse) {
        if (dexMod > strMod) {
            toHitMod = dexMod;
            damageMod = dexMod;
        } else {
            usedStrForDamage = true;
        }
    } else {
        usedStrForDamage = true;
    }

    // Special case: Unarmed Strike
    let damageDie = data.damage;
    if (name === "Unarmed Strike") {
        const hasMartialArts = features.some(f => f.id === "monk_martial_arts");
        if (hasMartialArts) {
            if (dexMod > strMod) {
                toHitMod = dexMod;
                damageMod = dexMod;
                usedStrForDamage = false;
            } else {
                usedStrForDamage = true;
            }
            // Martial arts die scales
            if (level >= 17) damageDie = "1d12";
            else if (level >= 11) damageDie = "1d10";
            else if (level >= 5) damageDie = "1d8";
            else damageDie = "1d6";
        } else {
            damageMod = Math.max(0, strMod);
            usedStrForDamage = true;
        }
    }

    let notes = data.properties.join(", ");

    if (data.mastery && data.mastery.length > 0) {
        notes += (notes ? ", " : "") + `Mastery: ${data.mastery[0]}`;
    }

    const damageBonuses = resolveFeatureDamageBonuses(
        features,
        features.activeIds || [],
        {
            attackAbility: usedStrForDamage ? "strength" : "dexterity",
            attackType: name === "Unarmed Strike" ? "unarmed" : "weapon"
        },
        level
    );
    damageMod += damageBonuses.reduce((total, bonus) => total + bonus.amount, 0);
    damageBonuses.forEach(({ amount, label }) => {
        notes += (notes ? ", " : "") + `(+${amount} ${label})`;
    });

    return {
        name,
        reach,
        toHit: toHitMod + profBonus,
        damage: damageDie === "1" ? (1 + damageMod) : `${damageDie} ${damageMod >= 0 ? "+" : ""}${damageMod}`,
        type: data.type,
        notes,
        usedStrForDamage // Added for external checks if needed
    };
};

// --- Sub-Components ---

const normalizeChoiceLabel = value => String(value)
    .toLowerCase()
    .replace(/['’]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map(word => word === "elves" ? "elf" : word === "ves" ? "f" : word.replace(/s$/, ""))
    .join(" ");

const matchesChoiceLabel = (optionName, selectedValue) => {
    if (typeof optionName !== "string" || typeof selectedValue !== "string" || !selectedValue) {
        return false;
    }

    const option = normalizeChoiceLabel(optionName);
    const selected = normalizeChoiceLabel(selectedValue);
    return option === selected || option.startsWith(`${selected} `);
};

const getSelectedSpeciesFeatureChoice = (feature, selectedVariant) => {
    if (!selectedVariant || !feature?.details) return null;

    const options = feature.details.Options;
    if (Array.isArray(options)) {
        const selectedOption = options.find(option =>
            matchesChoiceLabel(option?.name, selectedVariant)
        );
        if (selectedOption) return selectedOption.name;
    }

    for (const value of Object.values(feature.details)) {
        if (!Array.isArray(value?.rows)) continue;
        const selectedRow = value.rows.find(row =>
            Array.isArray(row) && matchesChoiceLabel(row[0], selectedVariant)
        );
        if (selectedRow && typeof selectedRow[0] === "string") return selectedRow[0];
    }

    return null;
};

export const ValueRenderer = ({
    value,
    level,
    themeRole,
    label,
    selectedTableRowValue,
    selectedOptionValue
}) => {
    if (value === null || value === undefined) return null;

    // Helper: checks whether a dict's keys are all level-range style
    // e.g. "1-8", "9-15", "16-20" or "1-2", "3-5" or "17+" or plain ints "1","5"
    const isLevelRangeKey = k => /^\d+$/.test(k) || /^\d+-\d+$/.test(k) || /^\d+\+$/.test(k);
    const renderTableCell = cell => {
        if (Array.isArray(cell)) {
            return cell.map((item, index) => (
                <span key={index}>
                    {index > 0 && ", "}
                    {processRichText(item)}
                </span>
            ));
        }
        return processRichText(cell);
    };

    const isLevelKeyedList =
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length > 0 &&
        Object.keys(value).every(key => /^\d+$/.test(key)) &&
        Object.values(value).every(Array.isArray);

    if (isLevelKeyedList) {
        const sortedLevels = Object.keys(value).sort((a, b) => Number(a) - Number(b));
        return (
            <div className="feature-data-table-scroll">
                <table className="feature-data-table">
                    <thead>
                        <tr>
                            <th>Level</th>
                            <th>{label
                                ? label.replaceAll("_", " ").replace(/\b\w/g, character => character.toUpperCase())
                                : "Options"}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {sortedLevels.map(spellLevel => (
                            <tr key={spellLevel}>
                                <td>{spellLevel}</td>
                                <td>{renderTableCell(value[spellLevel])}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }

    // 1. Level-scaling dictionaries (pure int keys OR range keys like "1-8", "9-15", "16-20")
    const isScaling =
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length > 0 &&
        Object.keys(value).every(isLevelRangeKey);

    if (isScaling) {
        const currentVal = resolveScalingValue(value, level);

        // Scaling values can themselves be objects.
        if (typeof currentVal === 'object' && currentVal !== null) {
            return (
                <div className="resolved-scaling-value">
                    <ValueRenderer
                        value={currentVal}
                        level={level}
                        themeRole={themeRole}
                    />
                </div>
            );
        }
        return (
            <span className="resolved-scaling-value">
                {processRichText(currentVal)}
            </span>
        );
    }

    // 2. Special badge categories (strings/arrays → pill badges)
    // Note: "uses" is intentionally excluded — when it's an object it's a scaling dict
    // handled above; when it's a plain number/string it falls to the primitive branch below.
    const category = label?.toLowerCase() || "";
    const isBadgeCategory = [
        "resists",
        "resistances",
        "immunities",
        "advantages",
        "senses",
    ].includes(category);
    if (isBadgeCategory) {
        const items =
            typeof value === 'string'
                ? value.split(', ')
                : Array.isArray(value)
                    ? value
                    : [value];
        return (
            <div className={`benefit-badges ${category}`}>
                {items.map((item, idx) => (
                    <span key={idx} className="benefit-badge">
                        {typeof item === 'object'
                            ? JSON.stringify(item)
                            : processRichText(item)}
                    </span>
                ))}
            </div>
        );
    }

    // 3. Arrays
    if (Array.isArray(value)) {
        return (
            <div className="value-list">
                {value.map((item, idx) => (
                    <div key={idx} className="value-list-item">
                        {typeof item === 'object' && item !== null ? (
                            <ValueRenderer
                                value={item}
                                level={level}
                                themeRole={themeRole}
                            />
                        ) : (
                            processRichText(item)
                        )}
                    </div>
                ))}
            </div>
        );
    }

    // 4. Objects
    if (typeof value === 'object') {
        if (Array.isArray(value.headers) && Array.isArray(value.rows)) {
            return (
                <div className="feature-data-table-scroll">
                    <table className="feature-data-table">
                        <thead>
                            <tr>
                                {value.headers.map((header, index) => (
                                    <th key={index}>{processRichText(header)}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {value.rows.map((row, rowIndex) => {
                                const isSelected = matchesChoiceLabel(row[0], selectedTableRowValue);

                                return (
                                    <tr
                                        key={rowIndex}
                                        className={isSelected ? "selected-ancestry-row" : undefined}
                                        aria-current={isSelected ? "true" : undefined}
                                    >
                                        {value.headers.map((_, cellIndex) => (
                                            <td key={cellIndex}>
                                                {renderTableCell(row[cellIndex])}
                                            </td>
                                        ))}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            );
        }

        // Options
        if (Array.isArray(value.Options)) {
            return (
                <div className="options-list">
                    {value.Options.map((opt, idx) => (
                        <div
                            key={idx}
                            className={`option-item ${matchesChoiceLabel(opt.name, selectedOptionValue) ? "selected-species-option" : ""}`}
                        >
                            <span className="option-name">
                                {opt.name}
                            </span>
                            {matchesChoiceLabel(opt.name, selectedOptionValue) && (
                                <span className="selected-option-label">Selected</span>
                            )}
                            {opt.description && (
                                <span className="option-desc">
                                    {processRichText(opt.description)}
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            );
        }

        // Regular key/value details — sort entries so numeric-range keys appear in
        // ascending order (e.g. "1-8" before "9-15" before "16-20")
        const sortedEntries = Object.entries(value).sort(([a], [b]) => {
            const aNum = parseInt(a);
            const bNum = parseInt(b);
            if (!isNaN(aNum) && !isNaN(bNum)) return aNum - bNum;
            return 0;
        });
        return (
            <div className="detail-pairs">
                {sortedEntries.map(([l, val]) => (
                    <div key={l} className="detail-pair">

                        <span className="detail-label">
                            {l}
                        </span>
                        <span className="detail-value">
                            <ValueRenderer
                                value={val}
                                label={l}
                                level={level}
                                themeRole={themeRole}
                                selectedTableRowValue={selectedTableRowValue}
                                selectedOptionValue={selectedOptionValue}
                            />
                        </span>
                    </div>
                ))}
            </div>
        );
    }

    // 5. Primitive values
    return (
        <span className="value-primitive">
            {processRichText(value)}
        </span>
    );
};

const AttackRow = ({ attack, onToggle, isExpanded }) => {
    return (
        <div className={`attack-row-wrapper ${isExpanded ? 'expanded' : ''}`}>
            <div className="attack-row" onClick={onToggle}>
                <span className="attack-name">{attack.name}</span>
                <span className="attack-reach">{attack.reach}</span>
                <span className="attack-hit">+{attack.toHit}</span>
                <span className="attack-damage">{attack.damage}</span>
                <span className="attack-type-icon" title={attack.type}>{attack.type[0]}</span>
            </div>
            {isExpanded && (
                <div className="attack-details-expanded">
                    <div className="attack-notes">{attack.notes}</div>
                </div>
            )}
        </div>
    );
};

const CombatWidget = ({ character, inventory, features, profBonus, weaponRules, activeFeatures, viewOnly }) => {
    const [expandedAttack, setExpandedAttack] = useState(null);

    const attacks = useMemo(() => {
        const list = [];
        const featuresWithActive = [...features];
        featuresWithActive.activeIds = activeFeatures;

        // 1. Always add Unarmed Strike
        list.push(calculateAttack("Unarmed Strike", character.data.abilities, profBonus, featuresWithActive, character.level, weaponRules));

        // 2. Add weapons from inventory
        inventory.forEach(item => {
            if (weaponRules[item.name]) {
                list.push(calculateAttack(item.name, character.data.abilities, profBonus, featuresWithActive, character.level, weaponRules));
            }
        });
        return list;
    }, [character, inventory, features, profBonus, weaponRules, activeFeatures]);

    const combatActions = useMemo(() => {
        const grouped = { Action: [], "Bonus Action": [], Reaction: [] };
        features.forEach(f => {
            const actionText = (f.details?.Action || f.details?.action || f.summary || f.description || "").toLowerCase();
            if (actionText.includes("bonus action")) grouped["Bonus Action"].push(f);
            else if (actionText.includes("reaction")) grouped["Reaction"].push(f);
            else if (actionText.includes("action") && !actionText.includes("bonus action")) grouped["Action"].push(f);
        });
        return grouped;
    }, [features]);

    return (
        <div className="combat-actions-content">
            <section className="combat-section">
                <h4>Attacks</h4>
                <div className="attacks-table">
                    <div className="attack-header">
                        <span>Name</span>
                        <span>Reach</span>
                        <span>Hit</span>
                        <span>Damage</span>
                        <span></span>
                    </div>
                    {attacks.map((atk, idx) => (
                        <AttackRow
                            key={idx}
                            attack={atk}
                            isExpanded={expandedAttack === idx}
                            onToggle={() => setExpandedAttack(expandedAttack === idx ? null : idx)}
                        />
                    ))}
                </div>
            </section>

            {Object.entries(combatActions).map(([type, list]) => (
                list.length > 0 && (
                    <section key={type} className="combat-section">
                        <h4>{type}s</h4>
                        <div className="action-list-compact">
                            {list.map(f => (
                                <div key={f.id} className="compact-action-item">
                                    <span className="action-name">{f.name}</span>
                                    <span className="action-summary-short">{f.summary}</span>
                                </div>
                            ))}
                        </div>
                    </section>
                )
            ))}
        </div>
    );
};

const RichFeature = ({
    feature, isExpanded, onToggle, level, isActive, onActivate, currentUses,
    characterData, classRules, allClassRules, ruleOptions, featureChoices, onUpdateChoice, availableSpells,
    availableSpellsByClass, featureChoiceChangeTokens, onAcceptRestChoiceChange, onDismissRestChoiceChange,
    viewOnly, isAuthorized, featureNotes, setFeatureNotes
}) => {
    const [isSurgeTableOpen, setIsSurgeTableOpen] = useState(false);
    const surgeTable = feature.details?.surge_table;
    const visibleDetails = surgeTable
        ? Object.fromEntries(Object.entries(feature.details).filter(([key]) => key !== "surge_table"))
        : feature.details;
    const activation = resolveFeatureActivation(feature, level);
    const maxUses = activation.maxUses;
    const hasUses = maxUses !== null;
    const isActivatable = activation.mode === "toggle";

    const rawChoice = featureChoices?.[feature.id];
    const currentChoices = Array.isArray(rawChoice) ? rawChoice : (rawChoice ? [rawChoice] : []);
    const options = resolveOptionsForFeature(
        feature,
        characterData,
        classRules,
        allClassRules,
        ruleOptions,
        availableSpells,
        availableSpellsByClass
    );
    const flatOptions = Array.isArray(options)
        ? options
        : Object.values(options).flat();
    const hasOptions = flatOptions.length > 0;
    const choiceLimit = resolveFeatureChoiceLimit(feature, level);
    const hasChoices = hasOptions && choiceLimit > 0 && feature.type !== 'subclass_feature';
    const restChoiceChange = resolveFeatureRestChoiceChange(feature, "long");
    const restChoiceChangeAvailable = Boolean(
        restChoiceChange &&
        hasChoices &&
        (featureChoiceChangeTokens?.[feature.id] || 0) > 0 &&
        currentChoices.length > 0 &&
        isAuthorized
    );
    const canChooseOptions = restChoiceChange
        ? hasChoices && currentChoices.length < choiceLimit && (!viewOnly || isAuthorized)
        : (!viewOnly && hasChoices);

    // Resolve the chosen options details
    const chosenOptionsDetails = currentChoices.map(choice => {
        const found = flatOptions.find(o => (typeof o === 'string' ? o : (o.id || o.name)) === choice);
        return found ? (typeof found === 'string' ? { name: found } : found) : { name: choice };
    });
    const selectedSpeciesVariant = feature.source === "Species"
        ? characterData?.data?.species_variant
        : undefined;
    const selectedSpeciesFeatureChoice = getSelectedSpeciesFeatureChoice(
        feature,
        selectedSpeciesVariant
    );

    return (
        <div className={`feature-card ${isExpanded ? "expanded" : "collapsed"} source-${feature.source || 'unknown'} ${isActive ? 'is-active' : ''} ${restChoiceChangeAvailable ? 'feature-choice-change-available' : ''}`}>
            <div className="feature-title" onClick={() => onToggle(feature.id)}>
                <div className="feature-title-left">
                    <span className="feature-name">{feature.name}</span>
                    {chosenOptionsDetails.map((opt, idx) => (
                        <span key={idx} className="feature-choice-badge">{opt.name}</span>
                    ))}
                    {selectedSpeciesFeatureChoice && (
                        <span className="feature-choice-badge">{selectedSpeciesFeatureChoice}</span>
                    )}
                    <span className="feature-source-tag">{feature.source}</span>
                    {isActive && <span className="active-tag">ACTIVE</span>}
                </div>
                <div className="feature-title-right">
                    {canChooseOptions && (
                        <button
                            className={`feature-choice-btn ${feature.type === 'subclass_choice' && currentChoices.length > 0 ? 'locked' : ''}`}
                            onClick={(e) => {
                                e.stopPropagation();
                                onUpdateChoice(feature, options, {
                                    appendOnlyChoices: Boolean(restChoiceChange && currentChoices.length > 0)
                                });
                            }}
                        >
                            {feature.type === 'subclass_choice' && currentChoices.length > 0
                                ? 'Locked'
                                : (currentChoices.length > 0 ? (currentChoices.length < choiceLimit ? 'Complete' : 'Change') : 'Choose')}
                        </button>
                    )}
                    {hasUses && (
                        <span className="feature-uses">
                            Uses: {currentUses !== undefined ? currentUses : maxUses} / {maxUses}
                        </span>
                    )}
                    <span className="feature-lvl">
                        {feature.source === 'Class' || feature.source === 'Subclass' ? `Lvl ${feature.level}` : ''}
                    </span>
                </div>
            </div>
            {restChoiceChangeAvailable && (
                <div className="feature-choice-change-prompt">
                    <p>{restChoiceChange.description}</p>
                    <div className="feature-choice-change-actions">
                        <button
                            type="button"
                            onClick={event => {
                                event.stopPropagation();
                                onAcceptRestChoiceChange(feature, options);
                            }}
                        >
                            Change one mastery
                        </button>
                        <button
                            type="button"
                            className="dismiss"
                            onClick={event => {
                                event.stopPropagation();
                                onDismissRestChoiceChange(feature.id);
                            }}
                        >
                            Keep current choices
                        </button>
                    </div>
                </div>
            )}
            {isExpanded && (
                <div className="feature-body">
                    {!viewOnly && isActivatable && (
                        <button
                            className={`activate-btn ${isActive ? 'active' : ''} ${hasUses && currentUses === 0 ? 'disabled' : ''}`}
                            onClick={(e) => {
                                e.stopPropagation();
                                onActivate(feature.id);
                            }}
                            disabled={!isActive && (currentUses ?? maxUses ?? 0) <= 0}
                            title={!isActive && (currentUses ?? 0) <= 0
                                ? "You have 0 uses for this feature. Check description to know how to gain them."
                                : ""}
                        >
                            {isActive ? "Deactive" : "Activate!"}
                        </button>
                    )}
                    {feature.summary && <p className="feature-summary"><strong>Summary:</strong> {processRichText(feature.summary)}</p>}
                    {feature.prerequisite && (() => {
                        const warning = checkFeatPrerequisites(
                            feature.prerequisite, characterData, level, classRules, allClassRules, ruleOptions
                        );
                        return (
                            <div className={`feat-prerequisite-line ${warning ? 'unmet' : 'met'}`}>
                                <span className="prereq-icon">{warning ? '⚠' : '✓'}</span>
                                <span className="prereq-text">
                                    Prerequisite: {Array.isArray(feature.prerequisite) ? feature.prerequisite.flat().join(', ') : feature.prerequisite}
                                </span>
                                {warning && (
                                    <span className="prereq-warning-inline"> — Not met: {warning}</span>
                                )}
                            </div>
                        );
                    })()}
                    {feature.effects && Array.isArray(feature.effects) && (
                        <div className="feat-effects-list">
                            {feature.effects.map((eff, i) => (
                                <p key={i} className="feat-effect-item">{processRichText(eff)}</p>
                            ))}
                        </div>
                    )}
                    {feature.description && (
                        <div className="feature-description">
                            {feature.description.split('\n').map((para, i) => (
                                <p key={i}>{processRichText(para)}</p>
                            ))}
                        </div>
                    )}
                    {surgeTable && (
                        <div className="wild-magic-surge-table-section">
                            <button
                                type="button"
                                className="wild-magic-surge-table-toggle"
                                aria-expanded={isSurgeTableOpen}
                                onClick={() => setIsSurgeTableOpen(open => !open)}
                            >
                                <span className={`wild-magic-surge-table-chevron ${isSurgeTableOpen ? "open" : ""}`}>
                                    ▸
                                </span>
                                {isSurgeTableOpen ? "Hide" : "View"} Wild Magic Surge Table (d100)
                            </button>
                            {isSurgeTableOpen && (
                                <div className="feature-data-table-scroll">
                                    <table className="feature-data-table wild-magic-surge-table">
                                        <thead>
                                            <tr>
                                                <th scope="col">d100</th>
                                                <th scope="col">Effect</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {Object.entries(surgeTable).map(([roll, effect]) => (
                                                <tr key={roll}>
                                                    <td>{roll}</td>
                                                    <td>{processRichText(effect)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                    {chosenOptionsDetails.length > 0 && (
                        <div className="chosen-options-list">
                            {chosenOptionsDetails.map((opt, idx) => {
                                const subChoiceId = `${feature.id}_sub_${idx}`;
                                const rawSubChoice = featureChoices?.[subChoiceId];
                                const currentSubChoices = Array.isArray(rawSubChoice) ? rawSubChoice : (rawSubChoice ? [rawSubChoice] : []);
                                // Check if this option (feat) has its own choices
                                const hasSubChoices = !!opt.choice;
                                return (
                                    <div key={idx} className="chosen-option-block">
                                        <div className="chosen-option-header">
                                            <h4>Selected: {opt.name}</h4>
                                            {!viewOnly && hasSubChoices && (
                                                <button
                                                    className="feature-choice-btn sub-choice-btn"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        // Create a virtual feature for the sub-choice overlay
                                                        const virtualFeature = {
                                                            ...feature,
                                                            id: subChoiceId,
                                                            name: `${opt.name} Choice`,
                                                            details: { choice: opt.choice }
                                                        };
                                                        onUpdateChoice(virtualFeature, opt.choice.options);
                                                    }}
                                                >
                                                    {currentSubChoices.length > 0 ? 'Change' : 'Choose'}
                                                </button>
                                            )}
                                        </div>
                                        {currentSubChoices.length > 0 && (
                                            <div className="sub-choice-badges">
                                                {currentSubChoices.map((c, i) => (
                                                    <span key={i} className="feature-choice-badge sub-badge">{c}</span>
                                                ))}
                                            </div>
                                        )}
                                        {opt.summary && (
                                            <p className="option-summary-line">
                                                {processRichText(opt.summary)}
                                            </p>
                                        )}
                                        {opt.description && (
                                            <div className="chosen-feat-description">
                                                {opt.description.split("\n").map((line, i) => (
                                                    <p key={i}>{processRichText(line)}</p>
                                                ))}
                                            </div>
                                        )}
                                        {opt.effects && Array.isArray(opt.effects) && (
                                            <div className="chosen-feat-effects">
                                                {opt.effects.map((effect, i) => (
                                                    <p key={i} className="chosen-feat-effect">
                                                        {processRichText(effect)}
                                                    </p>
                                                ))}
                                            </div>
                                        )}
                                        {opt.benefit && (
                                            <p>{processRichText(opt.benefit)}</p>
                                        )}
                                        {opt.details && (
                                            <div className="option-details">
                                                <ValueRenderer value={opt.details} level={level} />
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    {visibleDetails && Object.keys(visibleDetails).length > 0 && (
                        <div className="feature-details">
                            <ValueRenderer
                                value={visibleDetails}
                                level={level}
                                themeRole="view_only"
                                selectedTableRowValue={selectedSpeciesVariant}
                                selectedOptionValue={selectedSpeciesVariant}
                            />
                        </div>
                    )}
                    <div className="feature-notes-section">
                        <label className="feature-notes-label">
                            Notes ({(featureNotes?.[feature.id] || "").replace(/\s/g, "").length}/1000)
                        </label>

                        <textarea
                            className="feature-notes-input"
                            value={featureNotes?.[feature.id] || ""}
                            maxLength={2000}
                            placeholder="Write personal notes for this feature..."
                            onChange={(e) => {
                                const value = e.target.value;

                                const nonSpaceCount = value.replace(/\s/g, "").length;

                                if (nonSpaceCount > 1000) return;

                                setFeatureNotes(prev => ({
                                    ...prev,
                                    [feature.id]: value
                                }));
                            }}
                        >
                        </textarea>
                    </div>
                </div>
            )}
        </div>
    );
};

const HP_LAYOUT_CONSTRAINTS = {
    lg: { minW: 5, maxW: 6, minH: 4, maxH: 4 },
    md: { minW: 5, maxW: 6, minH: 4, maxH: 4 },
    sm: { minW: 4, maxW: 5, minH: 4, maxH: 4 },
    xs: { minW: 4, maxW: 4, minH: 4, maxH: 4 },
    xxs: { minW: 2, maxW: 2, minH: 4, maxH: 4 },
};

const LAYOUT_CONSTRAINTS = {
    header: { minW: 6, maxW: 12, minH: 4, maxH: 6 },
    hp: HP_LAYOUT_CONSTRAINTS.lg,
    abilities: { minW: 3, maxW: 4, minH: 5, maxH: 7 },
    saves: { minW: 2, maxW: 6, minH: 5, maxH: 7 },
    skills: { minW: 2, maxW: 4, minH: 11, maxH: 11 },
    features: { minW: 4, maxW: 12, minH: 4, maxH: 20 },
    species: { minW: 4, maxW: 12, minH: 7, maxH: 9 },
    combat: { minW: 6, maxW: 12, minH: 5, maxH: 15 },
    inventory: { minW: 4, maxW: 12, minH: 3, maxH: 20 },
    spellcasting: { minW: 6, maxW: 12, minH: 12, maxH: 15 },
    notes: { minW: 2, maxW: 4, minH: 11, maxH: 11 },
};

const DEFAULT_LAYOUTS = {
    lg: [
        { i: "header", x: 0, y: 0, w: 12, h: 5, ...LAYOUT_CONSTRAINTS.header },
        { i: "hp", x: 0, y: 5, w: 6, h: 4, ...HP_LAYOUT_CONSTRAINTS.lg },
        { i: "abilities", x: 6, y: 5, w: 3, h: 6, ...LAYOUT_CONSTRAINTS.abilities },
        { i: "saves", x: 9, y: 5, w: 3, h: 6, ...LAYOUT_CONSTRAINTS.saves },
        { i: "skills", x: 0, y: 9, w: 4, h: 12, ...LAYOUT_CONSTRAINTS.skills },
        { i: "species", x: 4, y: 11, w: 8, h: 8, ...LAYOUT_CONSTRAINTS.species },
        { i: "features", x: 4, y: 19, w: 8, h: 10, ...LAYOUT_CONSTRAINTS.features },
        { i: "combat", x: 4, y: 29, w: 8, h: 10, ...LAYOUT_CONSTRAINTS.combat },
        { i: "notes", x: 0, y: 20, w: 4, h: 12, ...LAYOUT_CONSTRAINTS.notes },
        { i: "inventory", x: 0, y: 39, w: 12, h: 6, ...LAYOUT_CONSTRAINTS.inventory },
        { i: "spellcasting", x: 0, y: 45, w: 12, h: 12, ...LAYOUT_CONSTRAINTS.spellcasting },
    ],
    md: [
        { i: "header", x: 0, y: 0, w: 10, h: 5, ...LAYOUT_CONSTRAINTS.header },
        { i: "hp", x: 0, y: 5, w: 6, h: 4, ...HP_LAYOUT_CONSTRAINTS.md },
        { i: "abilities", x: 6, y: 5, w: 4, h: 6, ...LAYOUT_CONSTRAINTS.abilities },
        { i: "saves", x: 0, y: 9, w: 5, h: 6, ...LAYOUT_CONSTRAINTS.saves },
        { i: "skills", x: 5, y: 11, w: 5, h: 12, ...LAYOUT_CONSTRAINTS.skills },
        { i: "species", x: 0, y: 14, w: 10, h: 8, ...LAYOUT_CONSTRAINTS.species },
        { i: "features", x: 0, y: 22, w: 10, h: 10, ...LAYOUT_CONSTRAINTS.features },
        { i: "combat", x: 0, y: 32, w: 10, h: 10, ...LAYOUT_CONSTRAINTS.combat },
        { i: "notes", x: 5, y: 23, w: 5, h: 12, ...LAYOUT_CONSTRAINTS.notes },
        { i: "inventory", x: 0, y: 42, w: 10, h: 6, ...LAYOUT_CONSTRAINTS.inventory },
        { i: "spellcasting", x: 0, y: 48, w: 10, h: 12, ...LAYOUT_CONSTRAINTS.spellcasting },
    ],
    sm: [
        { i: "header", x: 0, y: 0, w: 6, h: 6, ...LAYOUT_CONSTRAINTS.header },
        { i: "hp", x: 0, y: 6, w: 5, h: 4, ...HP_LAYOUT_CONSTRAINTS.sm },
        { i: "abilities", x: 0, y: 10, w: 6, h: 8, ...LAYOUT_CONSTRAINTS.abilities },
        { i: "saves", x: 0, y: 17, w: 6, h: 8, ...LAYOUT_CONSTRAINTS.saves },
        { i: "skills", x: 0, y: 25, w: 6, h: 12, ...LAYOUT_CONSTRAINTS.skills },
        { i: "species", x: 0, y: 37, w: 6, h: 10, ...LAYOUT_CONSTRAINTS.species },
        { i: "features", x: 0, y: 47, w: 6, h: 10, ...LAYOUT_CONSTRAINTS.features },
        { i: "combat", x: 0, y: 57, w: 6, h: 10, ...LAYOUT_CONSTRAINTS.combat },
        { i: "notes", x: 0, y: 37, w: 6, h: 12, ...LAYOUT_CONSTRAINTS.notes },
        { i: "inventory", x: 0, y: 67, w: 6, h: 8, ...LAYOUT_CONSTRAINTS.inventory },
        { i: "spellcasting", x: 0, y: 75, w: 6, h: 12, ...LAYOUT_CONSTRAINTS.spellcasting },
    ],
    xs: [
        { i: "header", x: 0, y: 0, w: 4, h: 6, ...LAYOUT_CONSTRAINTS.header },
        { i: "hp", x: 0, y: 6, w: 4, h: 4, ...HP_LAYOUT_CONSTRAINTS.xs },
        { i: "abilities", x: 0, y: 10, w: 4, h: 10, ...LAYOUT_CONSTRAINTS.abilities },
        { i: "saves", x: 0, y: 20, w: 4, h: 10, ...LAYOUT_CONSTRAINTS.saves },
        { i: "skills", x: 0, y: 30, w: 4, h: 12, ...LAYOUT_CONSTRAINTS.skills },
        { i: "species", x: 0, y: 42, w: 4, h: 10, ...LAYOUT_CONSTRAINTS.species },
        { i: "features", x: 0, y: 52, w: 4, h: 10, ...LAYOUT_CONSTRAINTS.features },
        { i: "combat", x: 0, y: 62, w: 4, h: 10, ...LAYOUT_CONSTRAINTS.combat },
        { i: "notes", x: 0, y: 42, w: 4, h: 12, ...LAYOUT_CONSTRAINTS.notes },
        { i: "inventory", x: 0, y: 72, w: 4, h: 8, ...LAYOUT_CONSTRAINTS.inventory },
        { i: "spellcasting", x: 0, y: 80, w: 4, h: 12, ...LAYOUT_CONSTRAINTS.spellcasting },
    ],
    xxs: [
        { i: "header", x: 0, y: 0, w: 2, h: 8, ...LAYOUT_CONSTRAINTS.header },
        { i: "hp", x: 0, y: 8, w: 2, h: 4, ...HP_LAYOUT_CONSTRAINTS.xxs },
        { i: "abilities", x: 0, y: 12, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.abilities },
        { i: "saves", x: 0, y: 24, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.saves },
        { i: "skills", x: 0, y: 36, w: 2, h: 15, ...LAYOUT_CONSTRAINTS.skills },
        { i: "species", x: 0, y: 51, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.species },
        { i: "features", x: 0, y: 63, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.features },
        { i: "combat", x: 0, y: 75, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.combat },
        { i: "notes", x: 0, y: 51, w: 2, h: 15, ...LAYOUT_CONSTRAINTS.notes },
        { i: "inventory", x: 0, y: 87, w: 2, h: 10, ...LAYOUT_CONSTRAINTS.inventory },
        { i: "spellcasting", x: 0, y: 97, w: 2, h: 12, ...LAYOUT_CONSTRAINTS.spellcasting },
    ],
};

const addSpellcastingAtBottom = (layouts) => {
    const updatedLayouts = { ...layouts };
    Object.keys(DEFAULT_LAYOUTS).forEach(breakpoint => {
        const breakpointLayout = layouts[breakpoint] || DEFAULT_LAYOUTS[breakpoint];
        const otherItems = breakpointLayout.filter(item => item.i !== "spellcasting");
        const defaultSpellcasting = DEFAULT_LAYOUTS[breakpoint].find(
            item => item.i === "spellcasting"
        );
        const bottomY = otherItems.reduce(
            (bottom, item) => Math.max(bottom, item.y + item.h),
            0
        );

        updatedLayouts[breakpoint] = [
            ...otherItems,
            { ...defaultSpellcasting, y: bottomY }
        ];
    });
    return updatedLayouts;
};

const resolveOptionsForFeature = (feature, characterData, classRules, allClassRules, ruleOptions, availableSpells, availableSpellsByClass, targetChoiceId = null) => {
    if (!feature) return [];

    // Handle sub-choices for a specific chosen option
    if (targetChoiceId) {
        // Find the choice object in ruleOptions (usually a feat)
        const allFeats = [...(ruleOptions.origin || []), ...(ruleOptions.general || []), ...(ruleOptions.fighting_style || []), ...(ruleOptions.epic_boon || [])];
        const chosenFeat = allFeats.find(f => (f.id || f.name) === targetChoiceId);
        if (chosenFeat && chosenFeat.choice) {
            return chosenFeat.choice.options || [];
        }
        return [];
    }

    const id = feature.id;
    const details = feature.details || {};

    // 1. Static Options from Details or details.choice
    // Note: Skip fast-path for subclasses so they can be prettified below
    if (details.choice?.options && !id.toLowerCase().includes('subclass')) return details.choice.options;
    if (details.expertise_choice_options) return details.expertise_choice_options;
    if (details.skills_affected) return details.skills_affected;

    // 2. Global Rule Options
    if (id.toLowerCase().includes('weapon_mastery')) {
        const weapons = ruleOptions.weapons || {};
        const masteries = ruleOptions.weapon_mastery || {};

        const weaponOptions = Object.entries(weapons)
            .filter(([_, data]) => data.mastery && (Array.isArray(data.mastery) ? data.mastery.length > 0 : true))
            .map(([name, data]) => {
                const masteryKey = Array.isArray(data.mastery) ? data.mastery[0] : data.mastery;
                const masteryData = masteries[masteryKey] || {};

                // Construct detailed description
                let desc = `**Stats:** ${data.damage || '1d4'} ${data.type || 'Physical'}. `;
                if (data.properties?.length > 0) desc += `${data.properties.join(', ')}. `;
                if (data.range) desc += `Range: ${data.range}. `;
                if (data.reach) desc += `Reach: ${data.reach}. `;

                desc += `\n\n**Mastery: ${masteryKey}**\n${masteryData.description || 'No description available.'}`;

                return {
                    id: name,
                    name: name,
                    description: desc
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

        return weaponOptions;
    }
    if (id.includes('fighting_style')) return ruleOptions.fighting_style || [];
    if (id === 'sorcerer_metamagic') return Object.values(ruleOptions.metamagic || {});
    if (id === 'warlock_eldritch_invocations') return Object.values(ruleOptions.invocations || {});

    // 3. Subclass Selection
    // ONLY the actual level-3 subclass_choice feature can select a subclass.
    // Later subclass_feature entries must never expose the subclass picker.
    const isLevel3SubclassChoice =
        feature.type === "subclass_choice" &&
        Number(feature.level) === 3;
    if (isLevel3SubclassChoice) {
        // Use the rules for the class that owns this feature
        const ownerRules =
            allClassRules?.[feature.classId] || classRules;
        const subclasses = ownerRules?.subclasses || {};
        return Object.keys(subclasses).map(key => {
            let prettyName = subclasses[key].name || key;
            prettyName = prettyName.replace(/^Path Of The /i, '');
            prettyName = prettyName
                .split('_')
                .map(word => word.charAt(0).toUpperCase() + word.slice(1))
                .join(' ');
            return {
                id: key,
                name: prettyName,
                description:
                    subclasses[key].description ||
                    subclasses[key].summary
            };
        });
    }

    // 4. Feats/Boons
    if ((id.includes('feat_or_asi') || id.includes('epic_boon')) && !id.startsWith('chosen_feat_')) {
        return {
            origin: ruleOptions.origin || [],
            general: ruleOptions.general || [],
            epic_boon: id.includes('epic_boon') ? (ruleOptions.epic_boon || []) : []
        };
    }

    // 5. Dynamic Lists (Expertise, Spells)
    // Map internal proficiency keys to display names
    const getProfName = (key) => key.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

    // Character proficiencies (true/false map)
    const profMap = characterData.data?.skillProficiencies || {};
    const expertiseMap = characterData.data?.skillExpertise || {};

    const proficiencies = Object.keys(profMap).filter(k => profMap[k]);
    const expertise = Object.keys(expertiseMap).filter(k => expertiseMap[k]);

    if (id.includes('expertise') || id.includes('deft_explorer')) {
        const available = proficiencies.filter(p => !expertise.includes(p));
        return available.map(getProfName);
    }

    if (id.includes('mystic_arcanum')) {
        const level = id.split('_').pop();
        const warlockSpells = availableSpellsByClass?.warlock || availableSpells;
        return (warlockSpells?.[level] || []).map(s => s.name);
    }

    if (id === 'wizard_spell_mastery') {
        // Level 1 and 2 chosen spells
        // const selected = characterData.data?.spellSelection?.leaded || []; // Re-check selection path
        // For now, return a prompt if we can't find them easily
        return ["Level 1 and 2 chosen spells will appear here"];
    }

    return [];
};

const FeatureChoiceOverlay = ({
    isOpen,
    onClose,
    feature,
    options,
    onSelect,
    currentChoice,
    level,
    character,
    classRules,
    allClassRules,
    ruleOptions,
    replaceSingleChoice = false,
    appendOnlyChoices = false
}) => {
    const [tempChoices, setTempChoices] = useState([]);
    const [replacementIndex, setReplacementIndex] = useState(null);
    const limit = resolveFeatureChoiceLimit(feature, level);
    const isMulti = limit > 1;
    const initialChoiceCount = Array.isArray(currentChoice)
        ? currentChoice.length
        : (currentChoice ? 1 : 0);

    const isSubclassChoice = feature?.type === 'subclass_choice';
    // Logic to check if choice is already made (locked)
    const isLocked = isSubclassChoice && currentChoice && currentChoice !== "";
    const isSingleReplacement = replaceSingleChoice && !isSubclassChoice;

    // Initialize temp choices from currentChoice
    useEffect(() => {
        if (isOpen) {
            const initial = Array.isArray(currentChoice) ? currentChoice : (currentChoice ? [currentChoice] : []);
            setTempChoices(initial);
            setReplacementIndex(null);
        }
    }, [isOpen, currentChoice]);

    if (!isOpen || !feature) return null;
    const groupedOptions = !Array.isArray(options);
    const flatOptions = Array.isArray(options) ? options : Object.values(options).flat();

    const allowDuplicates = feature?.details?.choice?.allow_duplicates;

    const handleToggleOption = async (optKey) => {
        if (isLocked) return; // Prevent interaction if locked

        if (isSingleReplacement) {
            if (replacementIndex === null || tempChoices.includes(optKey)) return;
            const nextChoices = [...tempChoices];
            nextChoices[replacementIndex] = optKey;
            const saved = await onSelect(feature.id, nextChoices);
            if (saved === false) return;
            onClose();
            return;
        }

        if (appendOnlyChoices) {
            setTempChoices(prev => {
                if (prev.includes(optKey) || prev.length >= limit) return prev;
                return [...prev, optKey];
            });
            return;
        }

        if (isMulti) {
            if (allowDuplicates) return; // Handled by + / - buttons
            setTempChoices(prev => {
                if (prev.includes(optKey)) return prev.filter(k => k !== optKey);
                if (prev.length < limit) return [...prev, optKey];
                return prev;
            });
        } else {
            onSelect(feature.id, optKey);
            onClose();
        }
    };

    const handleAddDuplicate = (optKey, e) => {
        e?.stopPropagation();
        if (isLocked) return;
        if (tempChoices.length < limit) {
            setTempChoices(prev => [...prev, optKey]);
        }
    };

    const handleRemoveDuplicate = (optKey, e) => {
        e?.stopPropagation();
        if (isLocked) return;
        setTempChoices(prev => {
            const idx = prev.lastIndexOf(optKey);
            if (idx !== -1) {
                const arr = [...prev];
                arr.splice(idx, 1);
                return arr;
            }
            return prev;
        });
    };

    const handleSaveMulti = () => {
        if (isLocked) return;
        if (appendOnlyChoices && tempChoices.length <= initialChoiceCount) return;
        onSelect(feature.id, tempChoices);
        onClose();
    };

    const renderChoiceOption = (opt, idx) => {
        const optKey = typeof opt === 'string' ? opt : (opt.id || opt.name);
        const count = tempChoices.filter(k => k === optKey).length;
        const isSelected = count > 0;
        const optName = typeof opt === 'string' ? opt : opt.name;
        const selectionBlocked = isSingleReplacement
            ? replacementIndex === null || isSelected
            : appendOnlyChoices && isSelected;
        const prerequisiteWarning = opt.prerequisite
            ? checkFeatPrerequisites(
                opt.prerequisite, character, level, classRules, allClassRules, ruleOptions
            )
            : null;
        const prerequisiteBlocked = !!prerequisiteWarning;
        const optDescRaw = typeof opt === 'string'
            ? null
            : (opt.description || opt.summary || opt.benefit || (opt.effects && opt.effects.join(' ')));
        return (
            <div
                key={idx}
                className={`choice-option-card
                    ${isSelected ? 'selected' : ''}
                    ${isLocked ? 'locked' : ''}
                ${prerequisiteBlocked || selectionBlocked ? 'disabled' : ''}
                `}
            onClick={() => !allowDuplicates && !prerequisiteBlocked && !selectionBlocked && handleToggleOption(optKey)}
            >
                <div className="option-name">
                    {optName}
                </div>
                {opt.prerequisite && (
                    <div className="feat-prerequisite">
                        Need: {
                            Array.isArray(opt.prerequisite)
                                ? opt.prerequisite.join(" • ")
                                : opt.prerequisite
                        }
                    </div>
                )}
                {optDescRaw && (
                    <div className="option-desc">
                        {processRichText(optDescRaw)}
                    </div>
                )}
                {allowDuplicates ? (
                    <div className="duplicate-counter">
                        <button
                            className="dup-btn"
                            onClick={(e) => handleRemoveDuplicate(optKey, e)}
                            disabled={count === 0 || isLocked}
                        >
                            -
                        </button>
                        <span className="dup-count">
                            {count}
                        </span>
                        <button
                            className="dup-btn"
                            onClick={(e) => handleAddDuplicate(optKey, e)}
                            disabled={tempChoices.length >= limit || isLocked}
                        >
                            +
                        </button>
                    </div>
                ) : (
                    isSelected && (
                        <div className="selected-tag">
                            {isLocked ? 'LOCKED' : 'SELECTED'}
                        </div>
                    )
                )}
            </div>
        );
    };

    return (
        <div className="choice-overlay-backdrop" onClick={onClose}>
            <div className="choice-overlay-card" onClick={(e) => e.stopPropagation()}>
                <div className="choice-overlay-header">
                    <div className="header-titles">
                        <h3>Choose for {feature.name}</h3>
                        <span className="choice-limit-hint">
                            {isSingleReplacement
                                ? "Replace exactly one of your existing choices."
                                : appendOnlyChoices
                                    ? `Add choices (${tempChoices.length - initialChoiceCount}/${limit - initialChoiceCount})`
                                    : `Select ${isMulti ? `up to ${limit}` : 'one'} (${tempChoices.length}/${limit})`}
                        </span>
                        {isSubclassChoice && !isLocked && (
                            <p className="subclass-warning" style={{ color: '#ff4444', fontWeight: 'bold', marginTop: '5px', fontSize: '0.85rem' }}>
                                Warning: This choice cannot be changed later.
                            </p>
                        )}
                        {isLocked && (
                            <p className="subclass-locked-msg" style={{ color: '#f1c40f', fontWeight: 'bold', marginTop: '5px', fontSize: '0.85rem' }}>
                                This choice is locked.
                            </p>
                        )}
                    </div>
                    <button className="close-btn" onClick={onClose}>✕</button>
                </div>
                {isSingleReplacement && (
                    <div className="choice-replacement-selector">
                        <p>Choose one mastery to replace:</p>
                        <div className="choice-replacement-options">
                            {tempChoices.map((choice, index) => {
                                const selectedOption = flatOptions.find(option =>
                                    (typeof option === "string" ? option : (option.id || option.name)) === choice
                                );
                                const label = typeof selectedOption === "string"
                                    ? selectedOption
                                    : (selectedOption?.name || choice);
                                return (
                                    <button
                                        key={`${choice}-${index}`}
                                        type="button"
                                        className={replacementIndex === index ? "selected" : ""}
                                        onClick={() => setReplacementIndex(index)}
                                    >
                                        {label}
                                    </button>
                                );
                            })}
                        </div>
                        {replacementIndex !== null && (
                            <p>Select a different weapon below to replace this mastery.</p>
                        )}
                    </div>
                )}
                <div className="choice-options-container">
                    {!groupedOptions ? (
                        options.map((opt, idx) => (
                            renderChoiceOption(opt, idx)
                        ))
                    ) : (
                        Object.entries(options).map(([category, feats]) => (
                            <div key={category} className="feat-category-group">
                                <h3 className="feat-category-title">
                                    {category === "origin" && "Origin Feats"}
                                    {category === "general" && "General Feats"}
                                    {category === "epic_boon" && "Epic Boons"}
                                </h3>

                                {feats.map((opt, idx) => (
                                    renderChoiceOption(opt, idx)
                                ))}
                            </div>
                        ))
                    )}
                </div>
                {isMulti && !isSingleReplacement && (
                    <div className="choice-overlay-footer">
                        <button
                            className="save-choice-btn"
                            onClick={handleSaveMulti}
                            disabled={appendOnlyChoices && tempChoices.length <= initialChoiceCount}
                        >
                            {appendOnlyChoices ? "Add Choices" : `Save ${tempChoices.length} Selections`}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

const SpellCard = ({
    spell,
    availableSlotsObj,
    addAlert,
    spellSlotsCurrent,
    setSpellSlotsCurrent,
    castingSpell,
    setCastingSpell,
    saveCharacter,
    sourceClass
}) => {
    const [isExpanded, setIsExpanded] = useState(false);

    const displayOrder = [
        "school",
        "action",
        "range",
        "components",
        "duration",
        "description",
        "damage",
        "damage_type",
        "spell_type",
        "scaling",
        "level_upgrade"
    ];

    const formatLabel = (key) => {
        return key
            .replaceAll("_", " ")
            .replace(/\b\w/g, l => l.toUpperCase());
    };

    const renderValue = (value) => {
        if (Array.isArray(value)) {
            return value.join(", ");
        }

        if (typeof value === "object" && value !== null) {
            return Object.entries(value)
                .map(([k, v]) =>
                    `${k}: ${renderValue(v)}`
                )
                .join(", ");
        }

        return value;
    };

    const spellLevel =
        spell.level ??
        0;

    const castableLevels = [];
    Object.entries(spellSlotsCurrent || {}).forEach(([poolName, slots]) => {
        Object.entries(slots).forEach(([level, amount]) => {
            if (
                parseInt(level) >= spellLevel &&
                amount > 0
            ) {
                castableLevels.push({
                    poolName,
                    level
                });
            }
        });
    });

    return (
        <div
            className={`prepared-spell-row expandable-spell ${isExpanded ? "expanded" : ""}`}
            onClick={() => setIsExpanded(!isExpanded)}
        >
            <div className="spell-header">
                <span className="spell-name">
                    {spell.name}
                    {sourceClass && (
                        <span className="spell-source-badge" style={{ fontSize: '0.7em', padding: '2px 6px', background: '#444', borderRadius: '4px', marginLeft: '8px', verticalAlign: 'middle' }}>
                            {sourceClass.charAt(0).toUpperCase() + sourceClass.slice(1)}
                        </span>
                    )}
                    {spell.isUnpreparedRitual && (
                        <span className="spell-source-badge ritual-unprepared-badge" style={{ fontSize: '0.7em', padding: '2px 6px', background: '#6b21a8', color: '#fff', borderRadius: '4px', marginLeft: '8px', verticalAlign: 'middle' }}>
                            📜 Ritual (Spellbook)
                        </span>
                    )}
                </span>

                {(
                    <div
                        className="cast-wrapper"
                        onClick={(e) => e.stopPropagation()}
                    >
                        {spell.isUnpreparedRitual ? (
                            <button
                                className="cast-spell-btn ritual-btn"
                                style={{ background: 'linear-gradient(135deg, #7b1fa2, #4a148c)', color: '#fff' }}
                                onClick={() => {
                                    addAlert(`You cast ${spell.name} as a Ritual (takes +10 min, no spell slot used)!`, "info");
                                }}
                            >
                                Cast Ritual (10m)
                            </button>
                        ) : (
                            <button
                                className="cast-spell-btn"
                                onClick={() => {
                                    if (spellLevel === 0) {
                                        addAlert(
                                            `You cast ${spell.name}!`,
                                            "success"
                                        );
                                        return;
                                    }

                                    setCastingSpell(
                                        castingSpell === spell.name
                                            ? null
                                            : spell.name
                                    );
                                }}
                            >
                                Cast
                            </button>
                        )}

                        {!spell.isUnpreparedRitual && spellLevel > 0 && castingSpell === spell.name && (
                            <div className="cast-dropdown">
                                {isRitualSpell(spell) && (
                                    <button
                                        className="cast-level-btn"
                                        style={{ background: '#6b21a8', color: '#fff' }}
                                        onClick={() => {
                                            addAlert(`You cast ${spell.name} as a Ritual (takes +10 min, no spell slot used)!`, "info");
                                            setCastingSpell(null);
                                        }}
                                    >
                                        Cast as Ritual (+10m)
                                    </button>
                                )}
                                {castableLevels.map(({ poolName, level }) => (
                                    <button
                                        key={`${poolName}-${level}`}
                                        className="cast-level-btn"
                                        onClick={() => {
                                            setSpellSlotsCurrent(prev => ({
                                                ...prev,
                                                [poolName]: {
                                                    ...prev[poolName],
                                                    [level]: prev[poolName][level] - 1
                                                }
                                            }));
                                            addAlert(
                                                `You cast ${spell.name} using ${poolName === "pact_magic" ? "Pact Magic" : "Spellcasting"} slot level ${level}!`,
                                                "success"
                                            );
                                            setCastingSpell(null);
                                        }}
                                    >
                                        {poolName === "pact_magic"
                                            ? `Pact Lv ${level}`
                                            : `Lv ${level}`
                                        }
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {isExpanded && (
                <div className="spell-body">
                    {displayOrder.map(field => {
                        const value = spell[field];

                        if (
                            value === null ||
                            value === undefined ||
                            value === "" ||
                            (Array.isArray(value) && value.length === 0) ||
                            (typeof value === "object" && value !== null && Object.keys(value).length === 0)
                        ) {
                            return null
                        }

                        return (
                            <p key={field}>
                                <strong>
                                    {formatLabel(field)}:
                                </strong>{" "}

                                {processRichText(renderValue(value))}
                            </p>
                        );
                    })}
                </div>
            )}
        </div>
    );
};


const getSpellcastingClasses = (character, allClassRules) => {
    if (!character?.data?.class_levels || !allClassRules) return [];
    const scClasses = [];
    for (const classEntry of character.data.class_levels) {
        const className = classEntry.class_name?.toLowerCase();
        const classData = allClassRules[className];
        if (!classData) continue;

        let rules = null;
        let source = null;

        const subclassName = classEntry.subclass?.toLowerCase();
        if (subclassName && classData.subclasses?.[subclassName]) {
            const subclassFeatures = classData.subclasses[subclassName].features;
            for (const level in subclassFeatures) {
                const feature = subclassFeatures[level]?.find(f => f.name === "Spellcasting" || f.id?.includes("spellcasting"));
                if (feature?.details) {
                    rules = feature.details;
                    source = "Subclass";
                    break;
                }
            }
        }

        if (!rules && classData.spellcasting) {
            rules = classData.spellcasting;
            source = "Class";
        }

        if (rules) {
            scClasses.push({ className, level: classEntry.level, rules: { ...rules, source } });
        }
    }
    return scClasses;
};

const isRitualSpell = (spell) => {
    if (!spell) return false;
    if (spell.ritual) return true;
    if (Array.isArray(spell.action) && spell.action.includes("Ritual")) return true;
    if (typeof spell.action === "string" && spell.action.includes("Ritual")) return true;
    return false;
};

const migrateSpellsData = (spells, scClasses) => {
    let result = {};
    if (Array.isArray(spells)) {
        if (scClasses.length > 0) {
            result = { [scClasses[0].className]: [...spells] };
        }
    } else if (spells) {
        result = { ...spells };
    }

    if (scClasses.some(c => c.className === 'wizard')) {
        const wizardPrepped = result.wizard || [];
        if (!result.wizard_spellbook) {
            result.wizard_spellbook = [...wizardPrepped];
        }
    }
    return result;
};



const SpellcastingWidget = ({
    hasSpellcasting,
    spellcastingRules,
    spellSlotsRules,
    spellSlotsCurrent,
    setSpellSlotsCurrent,
    addAlert,
    saveCharacter,
    character,
    availableSpells,
    availableSpellsByClass,
    isLayoutLocked,
    currentProficiencyBonus,
    onOpenOverlay,
    viewOnly,
    allClassRules
}) => {
    const [castingSpell, setCastingSpell] = useState(null);
    const [spellcastingSearchTerm, setSpellcastingSearchTerm] = useState("");
    const [spellTypeFilter, setSpellTypeFilter] = useState(null);
    const [selectedStatClass, setSelectedStatClass] = useState(null);

    const scClasses = useMemo(() => {
        return getSpellcastingClasses(character, allClassRules);
    }, [character, allClassRules]);

    const activeClassData = useMemo(() => {
        if (scClasses.length === 0) return null;
        return scClasses.find(c => c.className === selectedStatClass) || scClasses[0];
    }, [scClasses, selectedStatClass]);

    const activeRules = activeClassData?.rules || spellcastingRules;
    const activeClassName = activeClassData?.className || scClasses[0]?.className;

    const spellcasting = activeRules || {};
    const ability = spellcasting.ability || "intelligence";
    const abilityScore = character?.data?.abilities?.[ability.toLowerCase()] || 10;
    const mod = calculateModifier(abilityScore);
    const saveDC = 8 + currentProficiencyBonus + mod;
    const attackBonus = currentProficiencyBonus + mod;
    const progression = spellcasting.progression;
    const progressionKey = progression === "pact" ? "pact_magic" : progression;
    const slotsTable = spellSlotsRules?.[progressionKey];

    const availableSlotsObj = useMemo(() => {
        if (character?.data?.spell_slots_max && Object.keys(character.data.spell_slots_max).length > 0) {
            return character.data.spell_slots_max;
        }
        let slots = {};
        if (slotsTable) {
            let classLevel = 0;
            const currentClass = character.data.class_levels.find(
                cls => cls.class_name.toLowerCase() === character.data.class_name.toLowerCase()
            );
            if (currentClass) {
                classLevel = currentClass.level;
            }
            while (classLevel > 0 && !slotsTable[classLevel]) {
                classLevel--;
            }
            if (classLevel > 0) {
                slots = slotsTable[classLevel];
            }
        }
        return slots;
    }, [character, slotsTable]);

    useEffect(() => {
        if (!character || Object.keys(spellSlotsCurrent).length > 0 || Object.keys(availableSlotsObj).length === 0) return;
        setSpellSlotsCurrent(availableSlotsObj);
        saveCharacter({
            spell_slots_current: availableSlotsObj,
            spell_slots_max: availableSlotsObj
        });
    }, [character, spellSlotsCurrent, setSpellSlotsCurrent, availableSlotsObj, saveCharacter]);

    if (!hasSpellcasting || !spellcastingRules || !spellSlotsRules || !character) return null;

    const migratedSpells = migrateSpellsData(character.data.spells, scClasses);

    // Flatten spells for display (exclude non-class metadata like wizard_spellbook)
    const flattenedSelectedSpells = [];
    Object.entries(migratedSpells).forEach(([className, spellList]) => {
        if (className === 'wizard_spellbook' || !Array.isArray(spellList)) return;
        spellList.forEach(spellName => {
            flattenedSelectedSpells.push({ name: spellName, sourceClass: className });
        });
    });

    return (
        <div className="spellcasting-content">
            {!isLayoutLocked && <div className="widget-handle">⠿</div>}
            <div className="spellcasting-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '15px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '15px', flex: 1, flexWrap: 'wrap' }}>
                    <h3>Spellcasting</h3>
                    <div className="search-wrapper spell-search" style={{ margin: 0, flex: 1, minWidth: '200px', maxWidth: '250px' }}>
                        <input
                            type="text"
                            className="search-input"
                            placeholder="Search prepared spells..."
                            value={spellcastingSearchTerm}
                            onFocus={() => { if (spellTypeFilter) setSpellTypeFilter(null); }}
                            onChange={(e) => {
                                setSpellcastingSearchTerm(e.target.value);
                                if (e.target.value && spellTypeFilter) setSpellTypeFilter(null);
                            }}
                        />
                        <i className="fa-solid fa-magnifying-glass"></i>
                    </div>
                    <div className="feature-tabs" style={{ margin: 0 }}>
                        {["Area of Effect", "Buff", "Debuff", "Heal", "Melee Attack", "Ranged Attack", "Summon", "Target Save", "Utility"].map(t => (
                            <button
                                key={t}
                                onClick={() => {
                                    if (spellTypeFilter === t) { setSpellTypeFilter(null); }
                                    else { setSpellTypeFilter(t); setSpellcastingSearchTerm(""); }
                                }}
                                className={spellTypeFilter === t ? "active" : ""}
                            >
                                {t}
                            </button>
                        ))}
                    </div>
                </div>
                {!viewOnly && (
                    <button className="manage-spells-btn" onClick={onOpenOverlay} style={{ flexShrink: 0 }}>
                        📖 Manage Spells
                    </button>
                )}
            </div>

            <div className="spell-limits-summary" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                {scClasses.map(c => {
                    const isSelected = (activeClassName === c.className);
                    const selectedList = migratedSpells[c.className] || [];
                    const classSpells = availableSpellsByClass?.[c.className] || {};
                    const cantripsCount = selectedList.filter(name => {
                        for (const lvl in classSpells) {
                            if (classSpells[lvl].some(s => s.name === name && lvl === "0")) return true;
                        }
                        return false;
                    }).length;
                    const preparedCount = selectedList.length - cantripsCount;
                    const limitC = resolveScalingValue(c.rules?.cantrips_known, c.level) || 0;
                    const limitP = resolveScalingValue(c.rules?.spells_prepared, c.level) || 0;
                    return (
                        <button
                            type="button"
                            key={c.className}
                            className={`spell-stat-box spell-class-selector-btn ${isSelected ? 'active' : ''}`}
                            onClick={() => setSelectedStatClass(c.className)}
                            title={`Click to view ${c.className.charAt(0).toUpperCase() + c.className.slice(1)} spellcasting stats`}
                            style={{
                                padding: '6px 14px',
                                cursor: 'pointer',
                                color: isSelected ? '#ffffff' : '#e0e0e0',
                                background: isSelected ? 'rgba(255, 215, 0, 0.2)' : 'rgba(255, 255, 255, 0.08)',
                                border: isSelected ? '1px solid var(--accent)' : '1px solid rgba(255, 255, 255, 0.2)',
                                borderRadius: '6px',
                                textAlign: 'left',
                                transition: 'all 0.2s ease',
                                outline: 'none'
                            }}
                        >
                            <span className="spell-stat-label" style={{ marginBottom: '2px', display: 'block', color: isSelected ? '#ffd700' : '#e0e0e0', fontWeight: 'bold' }}>
                                {c.className.charAt(0).toUpperCase() + c.className.slice(1)} {scClasses.length > 1 && isSelected ? '★' : ''}
                            </span>
                            <span style={{ fontSize: '0.85em', color: isSelected ? '#ffffff' : '#b0b0b0', opacity: 0.95 }}>
                                C: {cantripsCount}/{limitC} | P: {preparedCount}/{limitP}
                            </span>
                        </button>
                    );
                })}
            </div>

            <div className="spell-stats-row">
                <div className="spell-stat-box">
                    <span className="spell-stat-label">
                        Ability {activeClassName ? `(${activeClassName.charAt(0).toUpperCase() + activeClassName.slice(1)})` : ''}
                    </span>
                    <span className="spell-stat-val">{ability.slice(0, 3).toUpperCase()}</span>
                </div>
                <div className="spell-stat-box">
                    <span className="spell-stat-label">Save DC</span>
                    <span className="spell-stat-val">{saveDC}</span>
                </div>
                <div className="spell-stat-box">
                    <span className="spell-stat-label">Attack Bonus</span>
                    <span className="spell-stat-val">+{attackBonus}</span>
                </div>
            </div>

            <div className="spell-slots-row">
                {
                    Object.entries(availableSlotsObj).map(
                        ([poolName, slots]) => (
                            <div
                                key={poolName}
                                className={`spell-slot-pool ${poolName === "pact_magic" ? "pact-slot-pool" : "normal-slot-pool"}`}
                            >
                                <h4>
                                    {
                                        poolName === "pact_magic"
                                            ? "Pact Magic Slots"
                                            : "Spell Slots"
                                    }
                                </h4>
                                {
                                    Object.keys(slots).map(level => (
                                        <div
                                            key={`${poolName}-${level}`}
                                            className="spell-slot-box"
                                        >
                                            <span className="slot-lvl">
                                                Lv {level}
                                            </span>
                                            <span className="slot-count">
                                                {
                                                    spellSlotsCurrent?.[poolName]?.[level]
                                                    ?? slots[level]
                                                }
                                            </span>
                                        </div>
                                    ))
                                }
                            </div>
                        ))
                }
            </div>

            <div className="prepared-spells-list scrollable">
                {["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map(level => {
                    const spellsAtLevel = availableSpells?.[level] || [];

                    let selectedAtLevel = flattenedSelectedSpells.filter(fs =>
                        spellsAtLevel.some(s => s.name === fs.name)
                    ).map(fs => {
                        const spellData = spellsAtLevel.find(s => s.name === fs.name);
                        return { ...spellData, sourceClass: fs.sourceClass };
                    });

                    let combinedAtLevel = [...selectedAtLevel];

                    const safeString = (val) => {
                        if (!val) return "";
                        if (typeof val === "string") return val;
                        if (Array.isArray(val)) return val.map(safeString).join(" ");
                        if (typeof val === "object") return Object.values(val).map(safeString).join(" ");
                        return String(val);
                    };

                    if (spellTypeFilter) {
                        const filterTerm = spellTypeFilter.toLowerCase();
                        combinedAtLevel = combinedAtLevel.filter(spell =>
                            safeString(spell.spell_type).toLowerCase().includes(filterTerm)
                        );
                    }

                    if (spellcastingSearchTerm) {
                        const term = spellcastingSearchTerm.toLowerCase();
                        combinedAtLevel = combinedAtLevel.filter(spell => {
                            return (
                                safeString(spell.name).toLowerCase().includes(term) ||
                                safeString(spell.school).toLowerCase().includes(term) ||
                                safeString(spell.action).toLowerCase().includes(term) ||
                                safeString(spell.range).toLowerCase().includes(term) ||
                                safeString(spell.components).toLowerCase().includes(term) ||
                                safeString(spell.duration).toLowerCase().includes(term) ||
                                safeString(spell.description).toLowerCase().includes(term) ||
                                safeString(spell.damage).toLowerCase().includes(term) ||
                                safeString(spell.damage_type).toLowerCase().includes(term) ||
                                safeString(spell.spell_type).toLowerCase().includes(term) ||
                                safeString(spell.level_upgrade).toLowerCase().includes(term)
                            );
                        });
                    }

                    if (combinedAtLevel.length === 0) return null;

                    return (
                        <div key={level} className="spell-level-group">
                            <h4>{level === "0" ? "Cantrips" : `Level ${level}`}</h4>
                            {combinedAtLevel.map((spell, idx) => (
                                <SpellCard
                                    key={`${spell.name}-${spell.sourceClass || 'sc'}-${idx}`}
                                    spell={spell}
                                    availableSlotsObj={availableSlotsObj}
                                    addAlert={addAlert}
                                    spellSlotsCurrent={spellSlotsCurrent}
                                    setSpellSlotsCurrent={setSpellSlotsCurrent}
                                    castingSpell={castingSpell}
                                    setCastingSpell={setCastingSpell}
                                    saveCharacter={saveCharacter}
                                    sourceClass={spell.sourceClass}
                                />
                            ))}
                        </div>
                    );
                })}
                {flattenedSelectedSpells.length === 0 && <div className="no-spells-note">No spells selected. Click 'Manage Spells' to choose.</div>}
            </div>
        </div>
    );
};

const SpellOverlay = ({
    show,
    minimized,
    onClose,
    onMinimize,
    onRestore,
    availableSpellsByClass,
    character,
    spellcastingRules,
    spellSlotsRules,
    onToggleSpell,
    allClassRules
}) => {
    const [spellSearchTerm, setSpellSearchTerm] = useState("");
    const [activeSpellClass, setActiveSpellClass] = useState(null);
    const [wizardSubTab, setWizardSubTab] = useState("spellbook");

    const scClasses = useMemo(() => {
        return getSpellcastingClasses(character, allClassRules);
    }, [character, allClassRules]);

    useEffect(() => {
        if (scClasses.length > 0 && (!activeSpellClass || !scClasses.find(c => c.className === activeSpellClass))) {
            setActiveSpellClass(scClasses[0].className);
        }
    }, [scClasses, activeSpellClass]);

    if (!show || !availableSpellsByClass) return null;

    const migratedSpells = migrateSpellsData(character.data.spells, scClasses);
    const activeClassData = scClasses.find(c => c.className === activeSpellClass);
    const activeAvailableSpells = availableSpellsByClass[activeSpellClass] || {};

    // Total spells selected across all classes
    let totalCantripsCount = 0;
    let totalPreparedCount = 0;

    Object.entries(migratedSpells).forEach(([className, spellList]) => {
        if (className === "wizard_spellbook") return;
        if (!Array.isArray(spellList)) return;
        const classAvailableSpells = availableSpellsByClass[className] || {};
        const cantrips = spellList.filter(name => {
            for (const lvl in classAvailableSpells) {
                if (classAvailableSpells[lvl].some(s => s.name === name && lvl === "0")) return true;
            }
            return false;
        }).length;
        totalCantripsCount += cantrips;
        totalPreparedCount += (spellList.length - cantrips);
    });

    const activeRules = activeClassData?.rules || spellcastingRules;
    const activeLevel = activeClassData?.level || character.level;

    const selectedSpellsActive = migratedSpells[activeSpellClass] || [];
    const wizardSpellbookActive = migratedSpells.wizard_spellbook || [];

    const progression = activeRules?.progression;
    const progressionKey = progression === "pact" ? "pact_magic" : progression;
    const slotsTable = progressionKey ? spellSlotsRules?.[progressionKey] : null;

    let maxSpellLevelForClass = 0;
    if (slotsTable && activeClassData) {
        let classLevel = activeClassData.level;
        while (classLevel > 0 && !slotsTable[classLevel]) {
            classLevel--;
        }
        if (classLevel > 0) {
            const slots = slotsTable[classLevel];
            maxSpellLevelForClass = Math.max(
                ...Object.keys(slots).map(Number)
            );
        }
    }

    const hasCantrips = !!(activeAvailableSpells["0"]?.length);

    const cantripsKnownLimit = resolveScalingValue(activeRules?.cantrips_known, activeLevel) || 0;
    const spellsPreparedLimit = resolveScalingValue(activeRules?.spells_prepared, activeLevel) || 0;

    const cantripsCountActive = selectedSpellsActive.filter(name => {
        for (const lvl in activeAvailableSpells) {
            if (activeAvailableSpells[lvl].some(s => s.name === name && lvl === "0")) return true;
        }
        return false;
    }).length;

    const preparedCountActive = selectedSpellsActive.length - cantripsCountActive;

    const cantripsAtLimit = cantripsCountActive >= cantripsKnownLimit;
    const spellsAtLimit = preparedCountActive >= spellsPreparedLimit;

    const hintText = activeSpellClass === "wizard"
        ? (wizardSubTab === "spellbook"
            ? "Spellbook Tab: Choose Level 1+ Wizard spells to learn and record in your Spellbook (starts with 6 at Lv 1, +2 per level up, plus transcribed spells)."
            : "Prepared Spells Tab: Choose Level 1+ spells from your active Spellbook to prepare for daily casting.")
        : (hasCantrips
            ? `Filtering by your max available spell slot level (Cantrips to Level ${maxSpellLevelForClass}). Spells chosen are saved automatically.`
            : `Filtering by your max available spell slot level (Level 1 to Level ${maxSpellLevelForClass}). Spells chosen are saved automatically.`);

    if (minimized) {
        return (
            <div className="spell-overlay-minimized">
                <span className="overlay-minimized-title">📖 Manage Spells</span>
                <button className="overlay-eye-btn" title="Restore spell panel" onClick={onRestore}>👁</button>
                <button className="close-btn overlay-close-min" onClick={onClose}>✕</button>
            </div>
        );
    }

    return (
        <div className="spell-overlay">
            <div className="spell-overlay-content">
                <div className="overlay-header">
                    <h2>Select Spells</h2>
                    <div className="overlay-header-actions">
                        <button className="overlay-eye-btn" title="Minimize — keep panel open while viewing character sheet" onClick={onMinimize}>👁</button>
                        <button className="close-btn" onClick={onClose}>✕</button>
                    </div>
                </div>

                {scClasses.length > 1 && (
                    <div className="feature-tabs" style={{ margin: '10px 0' }}>
                        {scClasses.map(c => (
                            <button
                                key={c.className}
                                onClick={() => setActiveSpellClass(c.className)}
                                className={activeSpellClass === c.className ? "active" : ""}
                            >
                                {c.className.charAt(0).toUpperCase() + c.className.slice(1)}
                            </button>
                        ))}
                    </div>
                )}

                {activeSpellClass === "wizard" && (
                    <div className="wizard-tab-toggle" style={{ display: 'flex', justifyContent: 'center', gap: '10px', margin: '12px 0' }}>
                        <button
                            type="button"
                            className={`wizard-subtab-btn ${wizardSubTab === 'spellbook' ? 'active' : ''}`}
                            onClick={() => setWizardSubTab('spellbook')}
                        >
                            📖 Spellbook
                        </button>
                        <button
                            type="button"
                            className={`wizard-subtab-btn ${wizardSubTab === 'prepared' ? 'active' : ''}`}
                            onClick={() => setWizardSubTab('prepared')}
                        >
                            ✨ Prepared Spells
                        </button>
                    </div>
                )}

                {activeSpellClass === "wizard" ? (
                    <div className="overlay-stats-bar">
                        <div className={`stat-pill ${cantripsAtLimit ? 'at-limit' : ''}`}>
                            Cantrips: <strong>{cantripsCountActive} / {cantripsKnownLimit}</strong>
                        </div>
                        {wizardSubTab === "spellbook" ? (
                            <div className="stat-pill">
                                Spellbook Spells: <strong>{wizardSpellbookActive.length} Learned</strong> (min {6 + 2 * (activeLevel - 1)})
                            </div>
                        ) : (
                            <div className={`stat-pill ${spellsAtLimit ? 'at-limit' : ''}`}>
                                Wizard Prepared: <strong>{preparedCountActive} / {spellsPreparedLimit}</strong>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="overlay-stats-bar">
                        <div className={`stat-pill ${cantripsAtLimit ? 'at-limit' : ''}`}>
                            {activeSpellClass ? activeSpellClass.charAt(0).toUpperCase() + activeSpellClass.slice(1) + ' ' : ''}Cantrips: <strong>{cantripsCountActive} / {cantripsKnownLimit}</strong>
                        </div>
                        <div className={`stat-pill ${spellsAtLimit ? 'at-limit' : ''}`}>
                            {activeSpellClass ? activeSpellClass.charAt(0).toUpperCase() + activeSpellClass.slice(1) + ' ' : ''}Prepared: <strong>{preparedCountActive} / {spellsPreparedLimit}</strong>
                        </div>
                        {scClasses.length > 1 && (
                            <div className="stat-pill" style={{ opacity: 0.8 }}>
                                Total Selected: {totalCantripsCount + totalPreparedCount}
                            </div>
                        )}
                    </div>
                )}

                <div className="search-wrapper spell-search" style={{ margin: '15px 0', maxWidth: 'none' }}>
                    <input
                        type="text"
                        className="search-input"
                        placeholder="Search spells by name or description (e.g. 'damage', 'fire', 'heal')..."
                        value={spellSearchTerm}
                        onChange={(e) => setSpellSearchTerm(e.target.value)}
                    />
                    <i className="fa-solid fa-magnifying-glass"></i>
                </div>

                <p className="overlay-hint">{hintText}</p>

                {activeSpellClass === "wizard" && wizardSubTab === "prepared" && wizardSpellbookActive.length === 0 && (
                    <div style={{ background: 'rgba(255, 167, 38, 0.15)', border: '1px solid #ffa726', padding: '12px 16px', borderRadius: '8px', margin: '15px 0', color: '#ffb74d', textAlign: 'center', fontSize: '0.9rem' }}>
                        <i className="fa-solid fa-book-open" style={{ marginRight: '8px' }}></i>
                        Your Spellbook is currently empty! Switch to the <strong>📖 Spellbook</strong> tab above to select spells you have learned before preparing them.
                    </div>
                )}

                <div className="spell-overlay-list">
                    {Object.keys(activeAvailableSpells).map(level => {
                        if (parseInt(level) > maxSpellLevelForClass && level !== "0") return null;

                        const term = spellSearchTerm.toLowerCase();
                        let spellsAtLevel = activeAvailableSpells[level].filter(s =>
                            s.name.toLowerCase().includes(term) ||
                            (s.description || "").toLowerCase().includes(term)
                        );

                        if (activeSpellClass === "wizard" && wizardSubTab === "prepared" && level !== "0") {
                            spellsAtLevel = spellsAtLevel.filter(s => wizardSpellbookActive.includes(s.name));
                        }

                        if (spellsAtLevel.length === 0 && (spellSearchTerm || (activeSpellClass === "wizard" && wizardSubTab === "prepared"))) return null;

                        return (
                            <div key={level} className="overlay-level-group">
                                <h3>{level === "0" ? "Cantrips" : `Level ${level}`}</h3>
                                <div className="spell-selection-grid">
                                    {spellsAtLevel.map(spell => {
                                        const isCantrip = level === "0";
                                        let isSelectedActive = false;
                                        let canSelect = false;

                                        if (activeSpellClass === "wizard") {
                                            if (isCantrip) {
                                                isSelectedActive = selectedSpellsActive.includes(spell.name);
                                                canSelect = isSelectedActive || !cantripsAtLimit;
                                            } else if (wizardSubTab === "spellbook") {
                                                isSelectedActive = wizardSpellbookActive.includes(spell.name);
                                                canSelect = true;
                                            } else {
                                                isSelectedActive = selectedSpellsActive.includes(spell.name);
                                                canSelect = isSelectedActive || !spellsAtLimit;
                                            }
                                        } else {
                                            isSelectedActive = selectedSpellsActive.includes(spell.name);
                                            canSelect = isSelectedActive || (isCantrip ? !cantripsAtLimit : !spellsAtLimit);
                                        }

                                        const isPreparedInWizard = (migratedSpells.wizard || []).includes(spell.name);
                                        const isInSpellbookWizard = (migratedSpells.wizard_spellbook || []).includes(spell.name);
                                        const selectedInClasses = Object.keys(migratedSpells).filter(cls => cls !== 'wizard_spellbook' && Array.isArray(migratedSpells[cls]) && migratedSpells[cls].includes(spell.name));

                                        return (
                                            <div
                                                key={spell.name}
                                                className={`spell-select-card ${isSelectedActive ? 'selected' : ''} ${!canSelect ? 'disabled' : ''}`}
                                                onClick={() => canSelect && onToggleSpell(spell.name, activeSpellClass, activeSpellClass === "wizard" ? wizardSubTab : "prepared")}
                                                style={{ position: 'relative' }}
                                            >
                                                <div className="spell-name">{spell.name}</div>
                                                <div className="spell-school">{spell.school}</div>

                                                {activeSpellClass === "wizard" && !isCantrip && (
                                                    <div style={{ marginTop: '6px', display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                                                        {isInSpellbookWizard && (
                                                            <span style={{ fontSize: '0.7em', padding: '2px 6px', background: '#2e7d32', color: '#fff', borderRadius: '4px' }}>
                                                                📖 In Book
                                                            </span>
                                                        )}
                                                        {isPreparedInWizard && (
                                                            <span style={{ fontSize: '0.7em', padding: '2px 6px', background: '#1565c0', color: '#fff', borderRadius: '4px' }}>
                                                                ✨ Prepared
                                                            </span>
                                                        )}
                                                    </div>
                                                )}

                                                {selectedInClasses.length > 0 && activeSpellClass !== "wizard" && (
                                                    <div className="spell-source-tags" style={{ marginTop: '5px', display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                                                        {selectedInClasses.map(cls => (
                                                            <span key={cls} style={{ fontSize: '0.75em', padding: '2px 6px', background: '#333', color: '#fff', borderRadius: '4px' }}>
                                                                {cls.charAt(0).toUpperCase() + cls.slice(1)}
                                                            </span>
                                                        ))}
                                                    </div>
                                                )}
                                                {isSelectedActive && <div className="spell-check">✓</div>}
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
};

function CharacterSheet() {
    const { id } = useParams();
    const navigate = useNavigate();
    const { token, user: currentUser } = useAuth();
    const { addAlert, updateAlert, confirm } = useNotification();
    const location = useLocation();

    const profileReadOnly = new URLSearchParams(location.search).get('view') === 'profile';
    const isEditMode = !profileReadOnly && location.pathname.endsWith('/edit');
    const [character, setCharacter] = useState(null);

    const isOwner = currentUser?.id && character?.user_id === currentUser?.id;
    const isAdmin = currentUser?.is_admin;
    const [activeSession, setActiveSession] = useState(null);
    const [sessionParticipants, setSessionParticipants] = useState([]);
    const [showTransferModal, setShowTransferModal] = useState(false);
    const [itemToTransfer, setItemToTransfer] = useState(null);
    const [showRestOverlay, setShowRestOverlay] = useState(false);
    const [pendingRestType, setPendingRestType] = useState(null);
    const [statModConfig, setStatModConfig] = useState({ isOpen: false, type: null, statKey: null, value: 0, label: "" });
    const [showGoldTransferModal, setShowGoldTransferModal] = useState(false);
    const [showGoldActionModal, setShowGoldActionModal] = useState(false);
    const [showRemoveGoldModal, setShowRemoveGoldModal] = useState(false);
    const [showAddGoldModal, setShowAddGoldModal] = useState(false);
    const [goldTransferAmount, setGoldTransferAmount] = useState(1);
    const [goldRemovalAmount, setGoldRemovalAmount] = useState(1);
    const [goldAdditionAmount, setGoldAdditionAmount] = useState(1);
    const [isRemovingGold, setIsRemovingGold] = useState(false);
    const [isAddingGold, setIsAddingGold] = useState(false);
    const [goldTransferRecipient, setGoldTransferRecipient] = useState(null);
    const [revealedGifts, setRevealedGifts] = useState({ gold: [], items: [] }); // { gold: [ids/timestamps], items: [originalIndexes] }
    const [pendingGifts, setPendingGifts] = useState({ gold: [], items: [] });
    const [isGiftsLoading, setIsGiftsLoading] = useState(false);
    const [isApplyingStatMod, setIsApplyingStatMod] = useState(false);
    const [levelingUpAlertId, setLevelingUpAlertId] = useState(null);


    // Experience Editor State
    const [xp, setXp] = useState(0);
    const [tempXp, setTempXp] = useState("");
    const [showXpEditor, setShowXpEditor] = useState(false);
    const [showMulticlassSelection, setShowMulticlassSelection] = useState(false);
    const [selectedLevelUpClass, setSelectedLevelUpClass] = useState(null);
    const [multiclassRules, setMulticlassRules] = useState({});
    // eslint-disable-next-line no-unused-vars
    const [levelUpPreviewMode, setLevelUpPreviewMode] = useState(false);
    const [allClassRules, setAllClassRules] = useState({});
    const levelUpAutoOpened = useRef(false);

    // Level Up Preview State
    const [previewLevel, setPreviewLevel] = useState(1);
    const [previewPage, setPreviewPage] = useState(1);
    const [isFeatureListTransitioning, setIsFeatureListTransitioning] = useState(false);
    const [previewChoices, setPreviewChoices] = useState({});
    const [previewExpandedFeatures, setPreviewExpandedFeatures] = useState({});
    const [previewSpells, setPreviewSpells] = useState([]);
    const [spellOverlayPreviewMode, setSpellOverlayPreviewMode] = useState(false);

    useEffect(() => {
        if (showXpEditor && !selectedLevelUpClass) {
            setPreviewLevel(character?.level || 1);
            setPreviewPage(1);
            setPreviewChoices({});
            setPreviewExpandedFeatures({});
        }
    }, [showXpEditor, character?.level, selectedLevelUpClass]);

    useEffect(() => {
        if (selectedLevelUpClass) {
            const className = selectedLevelUpClass.toLowerCase();
            if (!allClassRules[className]) {
                fetch(`${API_BASE_URL}/api/classes/${className}`)
                    .then(res => res.json())
                    .then(data => {
                        setAllClassRules(prev => ({
                            ...prev,
                            [className]: data
                        }));
                    })
                    .catch(err => console.error("Error fetching class rules for preview:", err));
            }
        }
    }, [selectedLevelUpClass, allClassRules]);

    const handlePreviewLevelChange = (lvl) => {
        if (lvl === previewLevel) return;
        setIsFeatureListTransitioning(true);
        setTimeout(() => {
            setPreviewLevel(lvl);
            setPreviewPage(1);
            setIsFeatureListTransitioning(false);
        }, 300);
    };

    const handlePreviewPageChange = (page) => {
        if (page === previewPage) return;
        setIsFeatureListTransitioning(true);
        setTimeout(() => {
            setPreviewPage(page);
            setIsFeatureListTransitioning(false);
        }, 300);
    };

    const isDM = activeSession && activeSession.dm_id === currentUser?.id;
    const isHostedRunGoldManager = Boolean(activeSession && (isDM || isAdmin));
    const canManageGold = Boolean((isOwner && isEditMode) || isHostedRunGoldManager);
    const isAuthorized = isOwner || isAdmin || isDM;
    const canEdit = isEditMode && (isOwner || isAdmin || isDM);
    const viewOnly = !canEdit;

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [ruleOptions, setRuleOptions] = useState({});
    const [choiceOverlay, setChoiceOverlay] = useState({ isOpen: false, feature: null });

    const [skills, setSkills] = useState({});
    const [maxHpModifier, setMaxHpModifier] = useState(0);
    const [inventoryItems, setInventoryItems] = useState([]);
    const [inventorySpellItemIndex, setInventorySpellItemIndex] = useState(null);
    const [inventorySpellChoice, setInventorySpellChoice] = useState("");
    const [gold, setGold] = useState(0);
    const [inventoryFilter, setInventoryFilter] = useState("All");
    const [classRules, setClassRules] = useState(null);
    const [layout, setLayout] = useState(null);
    const spellcastingAvailabilityRef = useRef(null);
    const spellcastingLayoutPendingRef = useRef(false);
    const [isLayoutLocked, setIsLayoutLocked] = useState(true);
    const [expandedFeatures, setExpandedFeatures] = useState({});
    const [featureFilter, setFeatureFilter] = useState("All");
    const [speciesRules, setSpeciesRules] = useState(null);
    const [backgroundRules, setBackgroundRules] = useState(null);
    const [featureUses, setFeatureUses] = useState({}); // ID -> current uses
    const [weaponRules, setWeaponRules] = useState({});
    const [armorRules, setArmorRules] = useState({});
    const [activeFeatures, setActiveFeatures] = useState([]); // Array of IDs
    const [spellSlotsRules, setSpellSlotsRules] = useState(null);
    const [availableSpells, setAvailableSpells] = useState(null);
    const [availableSpellsByClass, setAvailableSpellsByClass] = useState(null);
    const [showSpellOverlay, setShowSpellOverlay] = useState(false);
    const [spellOverlayMinimized, setSpellOverlayMinimized] = useState(false);
    const [featureChoices, setFeatureChoices] = useState({});
    const [featureChoiceChangeTokens, setFeatureChoiceChangeTokens] = useState({});
    const [featureNotes, setFeatureNotes] = useState({});
    const [spellSlotsCurrent, setSpellSlotsCurrent] = useState({});

    // Character Name Editing State
    const [isEditingName, setIsEditingName] = useState(false);
    const [nameInput, setNameInput] = useState("");

    // Level Up Overlay State
    const [showLevelUpOverlay, setShowLevelUpOverlay] = useState(false);
    const [levelUpMinimized, setLevelUpMinimized] = useState(false);
    const [previousLevel, setPreviousLevel] = useState(0);
    const [levelUpClass, setLevelUpClass] = useState(null);

    // Drag and Drop state for Inventory
    const [draggedItemIndex, setDraggedItemIndex] = useState(null);

    // Handle character rename
    const handleRenameName = async (newName) => {
        const trimmed = newName.trim();
        if (!trimmed || trimmed === character.name) {
            setIsEditingName(false);
            return;
        }
        try {
            const response = await fetch(`${API_BASE_URL}/api/characters/${id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ name: trimmed })
            });
            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Failed to rename character');
            }
            setCharacter(prev => prev ? { ...prev, name: trimmed } : prev);
            setIsEditingName(false);
        } catch (err) {
            addAlert(err.message, 'error');
        }
    };
    const [dragOverItemIndex, setDragOverItemIndex] = useState(null);

    // New HP related states
    const [currentHp, setCurrentHp] = useState(0);
    const [currentHpInput, setCurrentHpInput] = useState("0");
    const [temporaryHp, setTemporaryHp] = useState(0);
    const [temporaryHpInput, setTemporaryHpInput] = useState("0");
    const [showHpHint, setShowHpHint] = useState(false);
    const [deathSaves, setDeathSaves] = useState({ successes: 0, failures: 0 });
    const [baseMaxHp, setBaseMaxHp] = useState(0);
    const [effectiveMaxHp, setEffectiveMaxHp] = useState(0);
    const hpInputRef = useRef(null);
    const deathSaveSaveQueueRef = useRef(Promise.resolve());

    useEffect(() => {
        setCurrentHpInput(String(currentHp));
    }, [currentHp]);

    useEffect(() => {
        setTemporaryHpInput(String(temporaryHp));
    }, [temporaryHp]);

    useEffect(() => {
        if (viewOnly) return;

        const handleDocumentPointerDown = (event) => {
            const clickedHpInput = hpInputRef.current?.contains(event.target);
            setShowHpHint(Boolean(clickedHpInput));
        };

        document.addEventListener("pointerdown", handleDocumentPointerDown, true);
        return () => document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    }, [viewOnly]);

    const [characterLoaded, setCharacterLoaded] = useState(false);
    const notesRevisionRef = useRef(0);
    const acknowledgedNotesRevisionRef = useRef(0);
    const latestNotesRef = useRef([]);
    const notesSaveQueueRef = useRef(Promise.resolve(true));

    const openLevelUpSelection = useCallback(() => {
        setShowXpEditor(true);
        setLevelUpPreviewMode(true);

        if (character?.class?.name) {
            setSelectedLevelUpClass(character.class.name);

            const existingClasses = character.data?.class_levels || [];
            const primaryClassLevelInfo = existingClasses.find(
                c => c.class_name.toLowerCase() === character.class.name.toLowerCase()
            );

            const nextLevel = primaryClassLevelInfo
                ? primaryClassLevelInfo.level + 1
                : 1;

            setPreviewLevel(nextLevel);
        }

        setTimeout(() => {
            setShowMulticlassSelection(true);
        }, 50);

    }, [character]);

    // Consolidated Loading Logic
    const fetchData = useCallback(async () => {
        const notesRevisionAtStart = notesRevisionRef.current;
        const acknowledgedNotesRevisionAtStart = acknowledgedNotesRevisionRef.current;
        try {
            // 1. Fetch Global Rules first (Optional but good to have ready)
            const [weaponRes, armorRes, spellSlotsRes] = await Promise.all([
                fetch(`${API_BASE_URL}/api/rules/weapons`),
                fetch(`${API_BASE_URL}/api/rules/armor`),
                fetch(`${API_BASE_URL}/api/rules/spell_slots`)
            ]);

            const wRules = await weaponRes.json();
            const aRules = await armorRes.json();
            const sSlotsRules = await spellSlotsRes.json();

            setWeaponRules(wRules);
            setArmorRules(aRules);
            setSpellSlotsRules(sSlotsRules);

            // 2. Fetch Character Data
            const charRes = await fetch(`${API_BASE_URL}/api/characters/${id}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!charRes.ok) {
                if (charRes.status === 404) throw new Error("Character not found");
                throw new Error("Failed to load character");
            }
            const data = await charRes.json();
            const notesChangedDuringRequest =
                notesRevisionRef.current !== notesRevisionAtStart ||
                acknowledgedNotesRevisionRef.current !== acknowledgedNotesRevisionAtStart ||
                notesRevisionRef.current !== acknowledgedNotesRevisionRef.current;
            if (notesChangedDuringRequest) {
                data.data.notes = latestNotesRef.current;
            } else {
                latestNotesRef.current = data.data.notes || [];
            }

            // Check for pending rest
            if (data.pending_rest) {
                setPendingRestType(data.pending_rest);
                setShowRestOverlay(true);
            } else {
                setPendingRestType(null);
            }

            // Set immediate basic state
            setCharacter(data);
            setSkills(data.data.skillProficiencies || {});
            setGold(data.data.gold || 0);
            setXp(data.data.xp || 0);
            setTempXp(data.data.xp || 0);
            setActiveFeatures(data.data.activeFeatures || []);
            setFeatureUses(data.data.featureUses || {});
            setFeatureChoices(data.data.featureChoices || {});
            setFeatureChoiceChangeTokens(data.data.featureChoiceChangeTokens || {});
            setFeatureNotes(data.data.featureNotes || {});
            setSpellSlotsCurrent(data.data.spell_slots_current || {});
            setCharacterLoaded(true);

            // Initialize HP
            const initialBaseMaxHp = data.data.hp_max_base || 0;
            const initialMaxHpModifier = data.data.hp_modifier || 0;
            setBaseMaxHp(initialBaseMaxHp);
            setMaxHpModifier(initialMaxHpModifier);
            setEffectiveMaxHp(initialBaseMaxHp + initialMaxHpModifier);
            setCurrentHp(Math.floor(data.data.hp_current || 0));
            const savedTemporaryHp = Number(data.data.temp_hp);
            setTemporaryHp(normalizeTemporaryHp(savedTemporaryHp));
            const savedDeathSaves = data.data.death_saves || {};
            setDeathSaves({
                successes: normalizeDeathSaveCount(savedDeathSaves.successes),
                failures: normalizeDeathSaveCount(savedDeathSaves.failures)
            });

            // 3. Normalize Inventory (Needs wRules and aRules)
            const rawInventory = data.data.inventory || [];
            const normalizedInventory = rawInventory.map((item, idx) => {
                let normalized = typeof item === 'string' ? { name: item, quantity: 1, category: "Other", equipped: false } : { equipped: false, ...item };
                normalized.originalIndex = idx;
                if (typeof item === 'string') {
                    const match = item.match(/^(\d+)\s+(.*)$/);
                    if (match) { normalized.quantity = parseInt(match[1]); normalized.name = match[2]; }
                }
                if (normalized.name.endsWith('s') && !wRules[normalized.name]) {
                    const singular = normalized.name.slice(0, -1);
                    if (wRules[singular]) { normalized.name = singular; normalized.category = "Weapon"; }
                } else if (wRules[normalized.name]) { normalized.category = "Weapon"; }
                if (aRules[normalized.name]) normalized.category = "Armor";
                return normalized;
            });
            setInventoryItems(normalizedInventory);

            // 4. Fetch Specific Rules (Parallel)
            const rulePromises = [];
            const classFetches = {};
            if (data.data?.class_levels) {
                data.data.class_levels.forEach(cls => {
                    const className = cls.class_name.toLowerCase();
                    if (!classFetches[className]) {
                        classFetches[className] = fetch(
                            `${API_BASE_URL}/api/classes/${className}`
                        ).then(r => r.json());
                    }
                });
            } else if (data.class?.name) {
                const className = data.class.name.toLowerCase();
                classFetches[className] = fetch(
                    `${API_BASE_URL}/api/classes/${className}`
                ).then(r => r.json());
            }
            const classNames = Object.keys(classFetches);
            const classRulesPromises = classNames.map(
                name => classFetches[name]
            );
            rulePromises.push(...classRulesPromises);
            // Fetch spells for all character classes with only the character's
            // selected subclass and spell-granting sources.
            const classEntries = data.data?.class_levels?.length
                ? data.data.class_levels
                : (data.class?.name ? [{
                    class_name: data.class.name,
                    subclass: data.data?.subclass
                }] : []);
            const characterEntriesByName = new Map();
            classEntries.forEach(entry => {
                const className = entry.class_name.toLowerCase();
                if (!characterEntriesByName.has(className)) {
                    characterEntriesByName.set(className, entry);
                }
            });
            const characterClasses = [...characterEntriesByName.keys()];

            characterClasses.forEach(className => {
                rulePromises.push(
                    classFetches[className].then(classRuleData => {
                        const query = buildSpellAvailabilityQuery(
                            characterEntriesByName.get(className),
                            classRuleData,
                            data.data
                        );
                        return fetch(`${API_BASE_URL}/api/spells/${className}${query}`)
                            .then(r => r.json());
                    })
                );
            });
            if (data.data?.species) {
                rulePromises.push(fetch(`${API_BASE_URL}/api/species`).then(r => r.json()));
            }
            if (data.data?.background) {
                rulePromises.push(fetch(`${API_BASE_URL}/api/backgrounds`).then(r => r.json()));
            }

            const ruleResults = await Promise.all(rulePromises);
            let resultIdx = 0;

            let resolvedClassRules = null;
            const loadedClassRules = {};
            classNames.forEach(className => {
                loadedClassRules[className] = ruleResults[resultIdx++];
            });
            setAllClassRules(loadedClassRules);
            if (data.class?.name) {
                resolvedClassRules = loadedClassRules[data.class.name.toLowerCase()];
                setClassRules(resolvedClassRules);
            }

            const spellsByClass = {};
            const mergedSpells = {};
            characterClasses.forEach(className => {
                const classSpells = ruleResults[resultIdx++];
                spellsByClass[className] = classSpells;
                Object.entries(classSpells).forEach(([level, spells]) => {
                    if (!mergedSpells[level]) mergedSpells[level] = [];
                    spells.forEach(spell => {
                        if (!mergedSpells[level].some(existing => existing.name === spell.name)) {
                            mergedSpells[level].push(spell);
                        }
                    });
                });
            });
            setAvailableSpellsByClass(spellsByClass);
            setAvailableSpells(mergedSpells);

            if (data.data?.species) {
                const speciesList = ruleResults[resultIdx++];
                const species = speciesList.find(s => s.name.toLowerCase() === data.data.species.toLowerCase());
                if (species) setSpeciesRules(species);
            }

            if (data.data?.background) {
                const bgList = ruleResults[resultIdx++];
                const bg = bgList.find(b => b.name.toLowerCase() === data.data.background.toLowerCase());
                if (bg) setBackgroundRules(bg);
            }

            fetch(`${API_BASE_URL}/api/classes/multiclass-data`, {
                headers: {
                    "Authorization": `Bearer ${token}`
                }
            })
                .then(res => res.json())
                .then(data => {
                    setMulticlassRules(data)
                })

            // 4b. Fetch Global Rule Options (Weapon Mastery, Metamagic, Invocations)
            const optionsRes = await fetch(`${API_BASE_URL}/api/rules/options`);
            const featsRes = await fetch(`${API_BASE_URL}/api/feats`);

            if (optionsRes.ok && featsRes.ok) {
                const optionsData = await optionsRes.json();
                const featsData = await featsRes.json();
                setRuleOptions({ ...optionsData, ...featsData });
            }

            // 5. Check for Active Session Participation
            const sessionRes = await fetch(`${API_BASE_URL}/api/host/active`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (sessionRes.ok) {
                const activeSessions = await sessionRes.json();
                for (const s of activeSessions) {
                    if (!s.can_enter) continue;
                    const detailRes = await fetch(`${API_BASE_URL}/api/host/details/${s.id}`, {
                        headers: { 'Authorization': `Bearer ${token}` }
                    });
                    if (detailRes.ok) {
                        const details = await detailRes.json();
                        const me = details.participants.find(p => p.character && p.character.id === parseInt(id));
                        if (me) {
                            setActiveSession(details);
                            setSessionParticipants(details.participants.filter(p => p.character && p.character.id !== parseInt(id)));
                            break;
                        }
                    }
                }
            }

            // 6. Final Step: Layout Initialization
            if (data.data?.layout) {
                const mergedLayout = { ...data.data.layout };
                Object.keys(DEFAULT_LAYOUTS).forEach(bp => {
                    const defaultForBp = DEFAULT_LAYOUTS[bp];
                    const savedForBp = mergedLayout[bp] || [];
                    const savedKeys = new Set(savedForBp.map(item => item.i));
                    const updatedSaved = savedForBp.map(item => {
                        const constraints = item.i === "hp"
                            ? HP_LAYOUT_CONSTRAINTS[bp]
                            : LAYOUT_CONSTRAINTS[item.i];
                        if (constraints) {
                            const merged = { ...item, ...constraints };
                            if (constraints.minH && merged.h < constraints.minH) merged.h = constraints.minH;
                            if (constraints.minW && merged.w < constraints.minW) merged.w = constraints.minW;
                            if (item.i === "hp") {
                                merged.h = Math.min(merged.h, constraints.maxH);
                                merged.w = Math.min(merged.w, constraints.maxW);
                            }
                            return merged;
                        }
                        return item;
                    });
                    defaultForBp.forEach(defaultItem => {
                        if (!savedKeys.has(defaultItem.i)) updatedSaved.push(defaultItem);
                    });
                    mergedLayout[bp] = updatedSaved;
                });
                setLayout(mergedLayout);
            }

            if (data.data?.level_one_pending) {
                const fetchIsOwner = currentUser?.id && data.user_id === currentUser?.id;
                const fetchIsAdmin = currentUser?.is_admin;

                if (fetchIsOwner || fetchIsAdmin) {
                    setShowLevelUpOverlay(true);

                    setPreviousLevel(0);

                    setLevelUpClass(
                        data.data.class_name
                    );
                }
            }

            setLoading(false);

        } catch (err) {
            console.error("Load failed:", err);
            setError(err.message);
            setLoading(false);
        }
    }, [id, token, currentUser]);

    useEffect(() => {
        if (
            character &&
            character.data?.level_up_pending &&
            isOwner &&
            !levelUpAutoOpened.current
        ) {
            levelUpAutoOpened.current = true;
            openLevelUpSelection();
        }
    }, [
        character,
        isOwner,
        openLevelUpSelection
    ]);

    useEffect(() => {
        if (showLevelUpOverlay && levelingUpAlertId) {
            updateAlert(levelingUpAlertId, `Ascended! Time to choose your new powers.`, 'success', 5000);
            setLevelingUpAlertId(null);
        }
    }, [showLevelUpOverlay, levelingUpAlertId, updateAlert]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    // Live Polling Effect
    useEffect(() => {
        if (!token || !activeSession) return;

        const interval = setInterval(() => {
            fetchData();
        }, 5000);

        return () => clearInterval(interval);
    }, [token, activeSession, fetchData]);

    // Gift Reveal Logic
    useEffect(() => {
        if (!character) return;

        const newGoldGifts = (character.data.gold_gifts || []).filter(g =>
            !revealedGifts.gold.includes(g.id || `${g.amount}-${g.from_character_name}`) &&
            !pendingGifts.gold.some(p => (p.id === g.id && p.id !== undefined) || (p.amount === g.amount && p.from_character_name === g.from_character_name))
        );

        const newItems = inventoryItems.filter(item =>
            item.is_new_gift &&
            !revealedGifts.items.includes(item.originalIndex) &&
            !pendingGifts.items.some(p => p.originalIndex === item.originalIndex)
        );

        if (newGoldGifts.length > 0 || newItems.length > 0) {
            setIsGiftsLoading(true);
            setPendingGifts(prev => ({
                gold: [...prev.gold, ...newGoldGifts],
                items: [...prev.items, ...newItems]
            }));

            // Smoothly transit to notification after 5 seconds
            setTimeout(() => {
                setPendingGifts(prev => {
                    const goldToReveal = prev.gold;
                    const itemsToReveal = prev.items;

                    setRevealedGifts(rev => ({
                        gold: [...rev.gold, ...goldToReveal.map(g => g.id || `${g.amount}-${g.from_character_name}`)],
                        items: [...rev.items, ...itemsToReveal.map(i => i.originalIndex)]
                    }));

                    return { gold: [], items: [] };
                });
                setIsGiftsLoading(false);
            }, 5000);
        }
    }, [character, inventoryItems, revealedGifts, pendingGifts]);

    // Effect to update effectiveMaxHp when baseMaxHp or maxHpModifier changes
    useEffect(() => {
        setEffectiveMaxHp(baseMaxHp + maxHpModifier);
    }, [baseMaxHp, maxHpModifier]);

    const saveCharacter = useCallback((updates) => {
        return fetch(`${API_BASE_URL}/api/characters/${id}`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${token}`
            },
            body: JSON.stringify({
                data: updates
            })
        })
            .then(res => res.json())
            .then(data => {
                if (!data.success) {
                    console.error("Failed to save character updates");
                }
                return data.success;
            })
            .catch(err => {
                console.error("Error saving character:", err);
                return false;
            });
    }, [id, token]);

    const saveDeathSaves = useCallback((updates) => {
        deathSaveSaveQueueRef.current = deathSaveSaveQueueRef.current.then(
            () => saveCharacter(updates)
        );
    }, [saveCharacter]);

    // Effect to ensure currentHp doesn't exceed effectiveMaxHp
    useEffect(() => {
        if (loading) return;
        if (effectiveMaxHp > 0 && currentHp > effectiveMaxHp) {
            setCurrentHp(effectiveMaxHp);
            saveCharacter({ hp_current: effectiveMaxHp });
        }
    }, [currentHp, effectiveMaxHp, saveCharacter, loading]);

    useEffect(() => {
        if (!characterLoaded || !character?.id) return;
        if (currentHp !== 0 && (deathSaves.successes || deathSaves.failures)) {
            const resetDeathSaves = { successes: 0, failures: 0 };
            setDeathSaves(resetDeathSaves);
            saveDeathSaves({ death_saves: resetDeathSaves });
        }
    }, [characterLoaded, character?.id, currentHp, deathSaves, saveDeathSaves]);


    useEffect(() => {
        if (showXpEditor) {
            setTempXp(xp.toString());
        }
    }, [showXpEditor, xp]);

    const handleFeatureChoice = useCallback(async (
        featureId,
        choice,
        feature = null,
        isPreview = false,
        isRestChoiceChange = false
    ) => {
        if (isPreview) {
            setPreviewChoices(prev => ({ ...prev, [featureId]: choice }));
            return true;
        }
        const nextTokens = isRestChoiceChange
            ? consumeFeatureRestChoiceChange(featureChoiceChangeTokens, featureId)
            : null;
        if (isRestChoiceChange && !nextTokens) return false;

        const next = { ...featureChoices };
        if (
            feature &&
            (featureId.includes("feat_or_asi") || featureId.includes("epic_boon")) &&
            !featureId.includes("_sub_")
        ) {
            Object.keys(next).forEach(key => {
                if (key.startsWith(`${featureId}_sub_`)) {
                    delete next[key];
                }
            });
        }
        next[featureId] = choice;

        const updatePayload = { featureChoices: next };
        if (isRestChoiceChange) {
            updatePayload.featureChoiceChangeTokens = nextTokens;
            if (!await saveCharacter(updatePayload)) {
                addAlert("Could not save this mastery change. Please try again.", "error");
                return false;
            }
            setFeatureChoices(next);
            setFeatureChoiceChangeTokens(nextTokens);
            return true;
        }

        setFeatureChoices(next);
        if (featureId.includes('_subclass')) {
            const subclassId = Array.isArray(choice)
                ? (typeof choice[0] === 'string'
                    ? choice[0]
                    : (choice[0].id || choice[0].name))
                : (typeof choice === 'string'
                    ? choice
                    : (choice.id || choice.name));

            updatePayload.subclass = subclassId;
            updatePayload.subclass_class = feature.classId;
            setCharacter(prevChar => {
                if (!prevChar) return prevChar;
                const updatedClassLevels = prevChar.data.class_levels.map(cls => {
                    if (
                        feature &&
                        cls.class_name.toLowerCase() === feature.classId.toLowerCase()
                    ) {
                        return {
                            ...cls,
                            subclass: subclassId
                        };
                    }
                    return cls;
                });
                return {
                    ...prevChar,
                    class: {
                        ...prevChar.class,
                        subclass: subclassId
                    },
                    data: {
                        ...prevChar.data,
                        subclass: subclassId,
                        class_levels: updatedClassLevels
                    }
                };
            });
        }

        saveCharacter(updatePayload);
        return true;
    }, [addAlert, featureChoiceChangeTokens, featureChoices, saveCharacter]);

    const openRestChoiceChange = (feature, options) => {
        if (
            !resolveFeatureRestChoiceChange(feature, "long") ||
            !(featureChoiceChangeTokens[feature.id] > 0)
        ) {
            return;
        }

        setChoiceOverlay({
            isOpen: true,
            feature,
            options,
            replaceSingleChoice: true,
            isRestChoiceChange: true
        });
    };

    const dismissRestChoiceChange = async (featureId) => {
        const nextTokens = consumeFeatureRestChoiceChange(
            featureChoiceChangeTokens,
            featureId
        );
        if (!nextTokens) return;

        if (!await saveCharacter({ featureChoiceChangeTokens: nextTokens })) {
            addAlert("Could not save this decision. Please try again.", "error");
            return;
        }

        setFeatureChoiceChangeTokens(nextTokens);
    };

    const handleLevelUp = () => {
        if (!character) return;

        if (!selectedLevelUpClass) {
            addAlert("Choose a class before leveling up.", "warning");
            return;
        }
        const nextLevel = character.level + 1;
        const requiredXp = XP_THRESHOLDS[nextLevel] || 0;

        if (xp < requiredXp) {
            addAlert(`Not enough XP to level up to ${nextLevel}. Required: ${requiredXp}`, 'warning');
            return;
        }

        const loadingId = addAlert(`Initiating Level Up to Level ${nextLevel}...`, 'loading', 0);
        setLevelingUpAlertId(loadingId);

        fetch(`${API_BASE_URL}/api/characters/${id}/levelup`, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                class_name: selectedLevelUpClass
            })
        })
            .then(res => res.json())
            .then(data => {
                if (data.success) {

                    setShowXpEditor(false);
                    setShowMulticlassSelection(false);
                    setPreviewChoices({});
                    setLevelUpPreviewMode(false);
                    setSelectedLevelUpClass(null);

                    setPreviousLevel(character.level);
                    setLevelUpClass(selectedLevelUpClass);

                    setShowLevelUpOverlay(true);

                    updateAlert(
                        loadingId,
                        "Level up complete!",
                        "success",
                        5000
                    );

                    fetchData();
                } else {
                    updateAlert(loadingId, data.error || "Level up failed", 'error', 5000);
                    setLevelingUpAlertId(null);
                }
            })
            .catch(err => {
                console.error("Error during level up:", err);
                updateAlert(loadingId, "A mystical error occurred during Level Up.", 'error', 5000);
                setLevelingUpAlertId(null);
            });
    };

    const handleLevelDown = async () => {
        if (!(await confirm("Are you sure you want to level down? This will reset your stats for the previous level."))) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/characters/${id}/leveldown`, {
                method: "POST",
                headers: { "Authorization": `Bearer ${token}` }
            });
            const data = await res.json();
            if (res.ok) {
                addAlert("Level down successful", "info");

                if (data.data?.spell_slots_current) {
                    setSpellSlotsCurrent(
                        data.data.spell_slots_current
                    );
                }

                fetchData();
            } else {
                addAlert(data.error || "Level down failed", 'error');
            }
        } catch (err) {
            addAlert("An error occurred during level down", 'error');
        }
    };

    const handleXpAdjust = (amount) => {
        const currentThreshold = XP_THRESHOLDS[character.level] || 0;
        const nextThreshold = XP_THRESHOLDS[character.level + 1] || Infinity;
        const newXp = Math.max(currentThreshold, Math.min(nextThreshold, xp + amount));
        setXp(newXp);
        setTempXp(newXp.toString());
        saveCharacter({ xp: newXp });
    };

    const handleXpBlur = () => {
        let val = parseInt(tempXp) || 0;
        const currentThreshold = XP_THRESHOLDS[character.level] || 0;
        const nextThreshold = Math.min(999999, XP_THRESHOLDS[character.level + 1] || 999999);

        // If lower than threshold, reset to minimum
        if (val < currentThreshold) {
            val = currentThreshold;
        }
        // If higher than next level requirement (or 999,999), cap it
        if (val > nextThreshold) {
            val = nextThreshold;
        }

        setXp(val);
        setTempXp(val.toString());
        saveCharacter({ xp: val });
    };

    const getMulticlassStatus = (cls) => {
        const className = cls.toLowerCase();

        const existingClasses = character?.data?.class_levels || [];

        const alreadyHasClass = existingClasses.some(
            c => c.class_name.toLowerCase() === className
        );

        if (alreadyHasClass) {
            return "owned";
        }

        const targetClass = multiclassRules[className];

        if (!targetClass) {
            return "blocked";
        }

        // Supports both:
        // "Strength"
        // ["Strength", "Dexterity"]
        const requiredAbilities = Array.isArray(targetClass.primary_ability)
            ? targetClass.primary_ability
            : [targetClass.primary_ability];

        const hasRequirement = requiredAbilities.some(ability => {
            const abilityKey = ability.toLowerCase();

            const score = character?.data?.abilities?.[abilityKey] || 0;

            return score >= 13;
        });

        if (!hasRequirement) {
            return "blocked";
        }

        return "available";
    };

    const ABILITY_SCORES = useMemo(() => [
        { name: "Strength", key: "strength" },
        { name: "Dexterity", key: "dexterity" },
        { name: "Constitution", key: "constitution" },
        { name: "Intelligence", key: "intelligence" },
        { name: "Wisdom", key: "wisdom" },
        { name: "Charisma", key: "charisma" },
    ], []);

    const SKILL_LIST = useMemo(() => [
        { name: "Acrobatics", key: "acrobatics", ability: "dexterity" },
        { name: "Animal Handling", key: "animal_handling", ability: "wisdom" },
        { name: "Arcana", key: "arcana", ability: "intelligence" },
        { name: "Athletics", key: "athletics", ability: "strength" },
        { name: "Deception", key: "deception", ability: "charisma" },
        { name: "History", key: "history", ability: "intelligence" },
        { name: "Insight", key: "insight", ability: "wisdom" },
        { name: "Intimidation", key: "intimidation", ability: "charisma" },
        { name: "Investigation", key: "investigation", ability: "intelligence" },
        { name: "Medicine", key: "medicine", ability: "wisdom" },
        { name: "Nature", key: "nature", ability: "intelligence" },
        { name: "Perception", key: "perception", ability: "wisdom" },
        { name: "Performance", key: "performance", ability: "charisma" },
        { name: "Persuasion", key: "persuasion", ability: "charisma" },
        { name: "Religion", key: "religion", ability: "intelligence" },
        { name: "Sleight Of Hand", key: "sleight_of_hand", ability: "dexterity" },
        { name: "Stealth", key: "stealth", ability: "dexterity" },
        { name: "Survival", key: "survival", ability: "wisdom" },
    ], []);

    const currentProficiencyBonus = useMemo(() => character ? proficiencyBonus(character.level) : 2, [character]);

    // Proactive: Get proficient saves from class rules if available
    const proficientSaves = useMemo(() => {
        if (character?.data?.proficientSaves) {
            return character.data.proficientSaves;
        }
        if (classRules?.proficiencies?.saving_throws) {
            return classRules.proficiencies.saving_throws.map(s => s.toLowerCase());
        }
        return ["strength", "constitution"];
    }, [character?.data?.proficientSaves, classRules]);

    const toggleHeroicInspiration = () => {
        if (viewOnly || loading) return;
        const newValue = !character.data.heroicInspiration;
        setCharacter(prev => ({
            ...prev,
            data: {
                ...prev.data,
                heroicInspiration: newValue
            }
        }));
        saveCharacter({
            heroicInspiration: newValue
        });
    };

    const toggleSkillProficiency = (skillKey) => {
        setSkills(prev => {
            const newState = { ...prev, [skillKey]: !prev[skillKey] };
            saveCharacter({ skillProficiencies: newState });
            return newState;
        });
    };

    const toggleSkillExpertise = (skillKey) => {
        const currentExpertise = character.data?.skillExpertise || {};
        const newExpertise = {
            ...currentExpertise,
            [skillKey]: !currentExpertise[skillKey]
        };
        saveCharacter({
            skillExpertise: newExpertise
        });
        setCharacter(prev => ({
            ...prev,
            data: {
                ...prev.data,
                skillExpertise: newExpertise
            }
        }));
    };

    const toggleSaveProficiency = (abilityKey) => {
        const newSaves = proficientSaves.includes(abilityKey)
            ? proficientSaves.filter(key => key !== abilityKey)
            : [...proficientSaves, abilityKey];

        // Update the local character state immediately
        setCharacter(prev => ({
            ...prev,
            data: {
                ...prev.data,
                proficientSaves: newSaves
            }
        }));

        // Persist the change to the database
        saveCharacter({
            proficientSaves: newSaves
        });
    };

    const toggleFeatureActive = (featureId) => {
        const feature = availableFeatures.find(item => item.id === featureId);
        const { maxUses } = resolveFeatureActivation(feature, character?.level);
        const isActive = activeFeatures.includes(featureId);

        if (!isActive && maxUses !== null) {
            const currentUses = featureUses[featureId] ?? maxUses;
            if (currentUses <= 0) return;
            setFeatureUses(prevUses => ({
                ...prevUses,
                [featureId]: currentUses - 1
            }));
        }

        setActiveFeatures(prevActive => isActive
            ? prevActive.filter(id => id !== featureId)
            : [...prevActive, featureId]
        );
    };

    const updateCurrentHp = (value) => {
        let val = Math.floor(value);
        val = Math.min(val, Math.floor(effectiveMaxHp));
        val = Math.max(0, val);
        const updates = { hp_current: val };
        if (val !== 0 && (deathSaves.successes || deathSaves.failures)) {
            const resetDeathSaves = { successes: 0, failures: 0 };
            setDeathSaves(resetDeathSaves);
            updates.death_saves = resetDeathSaves;
            saveDeathSaves(updates);
        } else {
            saveCharacter(updates);
        }
        setCurrentHp(val);
    };

    const updateTemporaryHp = (value) => {
        const val = normalizeTemporaryHp(value);
        setTemporaryHp(val);
        setTemporaryHpInput(String(val));
        saveCharacter({ temp_hp: val });
    };

    const commitTemporaryHpInput = () => {
        let result;
        try {
            result = evaluateArithmeticExpression(temporaryHpInput);
            if (!Number.isFinite(result)) {
                throw new Error("Temporary hit points must be a finite number");
            }
        } catch {
            addAlert("Enter a valid temporary HP calculation using numbers and +, -, *, or /.", "warning");
            return;
        }

        updateTemporaryHp(result);
    };

    const updateDeathSave = (saveType) => {
        if (viewOnly || deathSaves[saveType] >= 3) return;

        const updatedDeathSaves = {
            ...deathSaves,
            [saveType]: deathSaves[saveType] + 1
        };
        setDeathSaves(updatedDeathSaves);
        saveDeathSaves({ death_saves: updatedDeathSaves });
    };

    const commitCurrentHpInput = () => {
        let result;
        try {
            result = evaluateArithmeticExpression(currentHpInput);
        } catch {
            addAlert("Enter a valid HP calculation using +, -, *, or /.", "warning");
            return;
        }

        const value = Math.max(0, Math.floor(Math.min(result, effectiveMaxHp)));
        updateCurrentHp(value);
        setCurrentHpInput(String(value));
    };

    useEffect(() => {
        if (!characterLoaded) return;
        saveCharacter({
            activeFeatures,
            featureUses,
            featureNotes
        });
    }, [activeFeatures, featureUses, featureNotes, characterLoaded, saveCharacter]);

    useEffect(() => {
        if (Object.keys(spellSlotsCurrent).length === 0) return;

        saveCharacter({
            spell_slots_current: spellSlotsCurrent
        });
    }, [spellSlotsCurrent, saveCharacter]);

    const applyStatModifier = async (type, statKey, newValue) => {
        setIsApplyingStatMod(true);
        const loadingId = addAlert(`Applying changes to ${statModConfig.label}...`, "loading", 0);

        try {
            const response = await fetch(`${API_BASE_URL}/api/characters/${id}/mod-stats`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({ type, stat: statKey, value: newValue })
            });

            if (!response.ok) throw new Error("Failed to update stat modifier");

            await fetchData(); // Sync all independent state variables
            updateAlert(loadingId, `${statModConfig.label} updated successfully!`, "success", 5000);
            setStatModConfig({ isOpen: false });
        } catch (err) {
            updateAlert(loadingId, err.message, "error", 5000);
        } finally {
            setIsApplyingStatMod(false);
        }
    };

    const handleCompleteRest = async (restType, restData) => {
        const loadingId = addAlert(`Processing ${restType.charAt(0).toUpperCase() + restType.slice(1)} Rest...`, "loading", 0);
        try {
            const endpoint = restType === 'long' ? 'long' : 'short';
            const requestData = restType === "long"
                ? {
                    ...restData,
                    featureChoiceChangeTokens: grantFeatureRestChoiceChanges(
                        availableFeatures,
                        "long",
                        featureChoiceChangeTokens,
                        featureChoices
                    )
                }
                : restData;
            const response = await fetch(`${API_BASE_URL}/api/characters/${id}/rest/${endpoint}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify(requestData)
            });

            if (!response.ok) throw new Error(`Failed to process ${restType} rest`);

            // Apply precise feature use restoration based on rechargeInfo objects
            if (restData.rechargedFeatures?.length) {
                setFeatureUses(prev => {
                    const updatedUses = { ...prev };
                    restData.rechargedFeatures.forEach(info => {
                        if (!info || !info.id) return;
                        if (info.restore === 'full' || !info.maxUses) {
                            // Full restore: delete the key so UI falls back to showing maxUses
                            delete updatedUses[info.id];
                        } else if (info.restore === 'partial') {
                            // Partial restore: add `amount` uses, capped at maxUses
                            const current = updatedUses[info.id] !== undefined
                                ? updatedUses[info.id]
                                : info.maxUses;
                            updatedUses[info.id] = Math.min(info.maxUses, current + info.amount);
                        }
                    });
                    return updatedUses;
                });
            }

            await fetchData(); // Sync all independent state variables (HP, Hit Dice, etc)
            updateAlert(loadingId, `${restType.charAt(0).toUpperCase() + restType.slice(1)} Rest complete!`, "success", 5000);
        } catch (err) {
            updateAlert(loadingId, err.message, "error", 5000);
            throw err;
        }
    };


    const getArmorRulesForItem = (item) => (
        armorRules[item?.name] || armorRules[item?.base_item] || null
    );

    const toggleEquip = (targetItem) => {
        setInventoryItems(prev => {
            const isShield = getArmorRulesForItem(targetItem)?.type === "Shield";

            const next = prev.map((item, idx) => {
                if (idx === targetItem.originalIndex) {
                    return { ...item, equipped: !item.equipped };
                }
                // Only allow one armor to be equipped at a time (excluding shields)
                const itemArmorRules = getArmorRulesForItem(item);
                if (!isShield && item.equipped && itemArmorRules && itemArmorRules.type !== "Shield") {
                    return { ...item, equipped: false };
                }
                return item;
            });
            saveCharacter({ inventory: next });
            return next;
        });
    };

    const removeFromInventory = async (index) => {
        const itemToRemove = inventoryItems[index];
        if (!itemToRemove) return;

        let shouldRemoveAll = false;
        if (itemToRemove.quantity > 1) {
            const result = await confirm(`This item has ${itemToRemove.quantity} copies. \n\nConfirm to remove JUST ONE copy, or Cancel to proceed to STACK REMOVAL option.`);
            if (result) {
                shouldRemoveAll = false;
            } else {
                if (await confirm(`Are you sure you want to remove ALL copies of ${itemToRemove.name}?`)) {
                    shouldRemoveAll = true;
                } else {
                    return;
                }
            }
        } else {
            if (!(await confirm(`Are you sure you want to remove ${itemToRemove.name} from your inventory?`))) return;
            shouldRemoveAll = true;
        }

        try {
            const res = await fetch(`${API_BASE_URL}/api/characters/${id}/inventory/remove`, {
                method: "POST",
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ index, remove_all: shouldRemoveAll })
            });

            if (res.ok) {
                addAlert("Item removed", 'info');
                fetchData();
            } else {
                addAlert("Failed to remove item", 'error');
            }
        } catch (err) {
            addAlert("An error occurred", 'error');
        }
    };

    const groupedInventory = useMemo(() => inventoryItems.reduce((acc, item, originalIndex) => {
        let category = item.category || "Other";
        if (getArmorRulesForItem(item)) category = "Armor";
        else if (weaponRules[item.name]) category = "Weapon";

        const term = (character?.data?.inventorySearchTerm || "").toLowerCase();
        if (term && !item.name.toLowerCase().includes(term)) return acc;

        const itemWithCat = { ...item, category, originalIndex };

        if (!acc[category]) acc[category] = [];
        acc[category].push(itemWithCat);

        // Populate the "All" category
        acc["All"].push(itemWithCat);

        return acc;
    }, { "All": [] }), [inventoryItems, armorRules, weaponRules, character?.data?.inventorySearchTerm]);

    const displayedItems = groupedInventory[inventoryFilter] || [];

    const inventorySpellItem = inventorySpellItemIndex === null
        ? null
        : inventoryItems[inventorySpellItemIndex];
    const inventorySpellItemDetails = getInventorySpellItemDetails(inventorySpellItem, armorRules);
    const inventorySpellOptions = useMemo(() => {
        if (!inventorySpellItemDetails || !availableSpellsByClass) return [];

        const allowedSchools = inventorySpellItemDetails.type === "armor"
            ? new Set(["abjuration", "illusion"])
            : inventorySpellItemDetails.type === "weapon"
                ? new Set(["conjuration", "divination", "evocation", "necromancy", "transmutation"])
                : null;
        const spellcastingClasses = getSpellcastingClasses(character, allClassRules);
        const spells = new Map();

        spellcastingClasses.forEach(classEntry => {
            const classSpells = availableSpellsByClass[classEntry.className] || {};
            const progression = classEntry.rules?.progression;
            const progressionKey = progression === "pact" ? "pact_magic" : progression;
            const slotsTable = progressionKey ? spellSlotsRules?.[progressionKey] : null;
            let classLevel = Number(classEntry.level) || 0;
            while (classLevel > 0 && !slotsTable?.[classLevel]) classLevel -= 1;
            const maxSpellLevel = classLevel > 0
                ? Math.max(...Object.keys(slotsTable[classLevel]).map(Number))
                : 0;

            Object.entries(classSpells).forEach(([level, availableAtLevel]) => {
                const spellLevel = Number(level);
                if (
                    !inventorySpellItemDetails.levels.includes(spellLevel) ||
                    (spellLevel > 0 && spellLevel > maxSpellLevel)
                ) {
                    return;
                }
                availableAtLevel.forEach(spell => {
                    if (spell.available_for_selection !== true) return;
                    if (allowedSchools && !allowedSchools.has(spell.school?.toLowerCase())) return;
                    spells.set(`${spellLevel}:${spell.name}`, {
                        ...spell,
                        level: spellLevel
                    });
                });
            });
        });

        return [...spells.values()].sort((left, right) =>
            left.name.localeCompare(right.name) || left.level - right.level
        );
    }, [
        inventorySpellItemDetails,
        availableSpellsByClass,
        character,
        allClassRules,
        spellSlotsRules
    ]);

    const openInventorySpellSelector = (item) => {
        const details = getInventorySpellItemDetails(item, armorRules);
        if (!details) return;
        const selectedValue = details.spellName && Number.isInteger(details.spellLevel)
            ? `${details.spellLevel}:${details.spellName}`
            : "";
        setInventorySpellItemIndex(item.originalIndex);
        setInventorySpellChoice(selectedValue);
    };

    const saveInventorySpellChoice = async () => {
        if (!inventorySpellItem || !inventorySpellItemDetails || !inventorySpellChoice) return;
        const selectedSpell = inventorySpellOptions.find(spell =>
            `${spell.level}:${spell.name}` === inventorySpellChoice
        );
        if (!selectedSpell) {
            addAlert("Choose an eligible spell before saving.", "warning");
            return;
        }

        const levelLabel = selectedSpell.level === 0 ? "Cantrip" : `Level ${selectedSpell.level}`;
        const updatedItem = {
            ...inventorySpellItem,
            name: inventorySpellItemDetails.type === "scroll"
                ? `Spell Scroll ${levelLabel} ${selectedSpell.name}`
                : `Enspelled ${inventorySpellItemDetails.baseItem} ${levelLabel} ${selectedSpell.name}`,
            spell: selectedSpell.name,
            spell_level: selectedSpell.level
        };
        const updatedInventory = inventoryItems.map((item, index) =>
            index === inventorySpellItemIndex ? updatedItem : item
        );
        const saved = await saveCharacter({ inventory: updatedInventory });
        if (!saved) {
            addAlert("Could not save the spell assigned to this item.", "error");
            return;
        }

        setInventoryItems(updatedInventory);
        setInventorySpellItemIndex(null);
        setInventorySpellChoice("");
        addAlert(`Assigned ${selectedSpell.name} to ${updatedItem.name}.`, "success");
    };

    // --- Drag and Drop Handlers for Inventory ---
    const togglePrivacy = () => {
        if (!isOwner && !isAdmin) return;

        fetch(`${API_BASE_URL}/api/characters/${id}/toggle-privacy`, {
            method: "POST",
            headers: { "Authorization": `Bearer ${token}` }
        })
            .then(res => res.json())
            .then(data => {
                if (data.success) {
                    setCharacter(prev => ({ ...prev, is_private: data.is_private }));
                }
            })
            .catch(err => console.error("Error toggling privacy:", err));
    };

    const handleAcceptItemWithScroll = async (originalIndex) => {
        const itemElement = document.getElementById(`inv-item-${originalIndex}`);
        if (itemElement) {
            itemElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
            itemElement.classList.add('highlight-gift-flash');

            // Wait for user to see the highlight
            setTimeout(async () => {
                await handleAcknowledgeItem(originalIndex);
                itemElement.classList.remove('highlight-gift-flash');
            }, 2500);
        } else {
            // Fallback if element not found (e.g. filtered out)
            setInventoryFilter("All");
            setTimeout(() => {
                const retryEl = document.getElementById(`inv-item-${originalIndex}`);
                if (retryEl) {
                    retryEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    retryEl.classList.add('highlight-gift-flash');
                }
                handleAcknowledgeItem(originalIndex);
            }, 100);
        }
    };

    const transferItem = async (index, targetCharId) => {
        const itemToTransfer = inventoryItems[index];
        const recipientName = targetCharId === 'vault' ? 'the Party Vault' : 'this character';
        if (!await confirm(`Are you sure you want to send ${itemToTransfer.name} to ${recipientName}?`)) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/host/${activeSession.id}/transfer-item`, {
                method: "POST",
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    sender_char_id: id,
                    receiver_char_id: targetCharId,
                    item_index: index
                })
            });
            const data = await res.json();
            if (res.ok) {
                addAlert(
                    targetCharId === 'vault'
                        ? `Added ${itemToTransfer.name} to the Party Vault!`
                        : `Sent ${itemToTransfer.name}!`,
                    'success'
                );
                fetchData();
                setShowTransferModal(false);
            } else {
                addAlert(data.error || "Transfer failed", 'error');
            }
        } catch (err) {
            addAlert("An error occurred during transfer", 'error');
        }
    };

    const transferGold = async (targetCharId) => {
        const recipientName = targetCharId === 'vault' ? 'the Party Vault' : 'this character';
        if (!await confirm(`Are you sure you want to send ${goldTransferAmount} GP to ${recipientName}?`)) return;

        try {
            const res = await fetch(`${API_BASE_URL}/api/host/${activeSession.id}/transfer-gold`, {
                method: "POST",
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    sender_char_id: id,
                    receiver_char_id: targetCharId,
                    amount: goldTransferAmount
                })
            });
            const data = await res.json();
            if (res.ok) {
                addAlert(
                    targetCharId === 'vault'
                        ? `Added ${goldTransferAmount} GP to the Party Vault!`
                        : `Sent ${goldTransferAmount} GP!`,
                    'success'
                );
                fetchData();
                setShowGoldTransferModal(false);
            } else {
                addAlert(data.error || "Transfer failed", 'error');
            }
        } catch (err) {
            addAlert("An error occurred during gold transfer", 'error');
        }
    };

    const openGoldActions = () => {
        if (isOwner && isEditMode && activeSession) {
            setShowGoldActionModal(true);
            return;
        }
        if (isHostedRunGoldManager && !(isOwner && isEditMode)) {
            setGoldAdditionAmount(1);
            setShowAddGoldModal(true);
            return;
        }
        if (!isOwner || !isEditMode) return;
        setGoldRemovalAmount(1);
        setShowRemoveGoldModal(true);
    };

    const addGold = async () => {
        const amount = Number(goldAdditionAmount);
        if (!Number.isInteger(amount) || amount <= 0 || isAddingGold || !activeSession) return;

        setIsAddingGold(true);
        try {
            const res = await fetch(`${API_BASE_URL}/api/host/${activeSession.id}/add-gold`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`
                },
                body: JSON.stringify({ character_id: id, amount })
            });
            const data = await res.json();
            if (!res.ok) {
                addAlert(data.error || "Could not add gold to this character.", "error");
                return;
            }

            setGold(data.new_gold);
            setCharacter(prev => ({
                ...prev,
                data: { ...prev.data, gold: data.new_gold }
            }));
            setShowAddGoldModal(false);
            addAlert(`Added ${amount} GP to the inventory.`, "success");
        } catch (err) {
            addAlert(err.message || "Could not add gold to this character.", "error");
        } finally {
            setIsAddingGold(false);
        }
    };

    const removeGold = async () => {
        const amount = Number(goldRemovalAmount);
        if (!Number.isInteger(amount) || amount <= 0 || amount > gold || isRemovingGold) return;

        setIsRemovingGold(true);
        try {
            const newBalance = gold - amount;
            const saved = await saveCharacter({ gold: newBalance });
            if (!saved) {
                addAlert("Could not remove gold from this character.", "error");
                return;
            }

            setGold(newBalance);
            setCharacter(prev => ({
                ...prev,
                data: { ...prev.data, gold: newBalance }
            }));
            setShowRemoveGoldModal(false);
            addAlert(`Removed ${amount} GP from the inventory.`, "success");
        } catch (err) {
            addAlert(err.message || "Could not remove gold from this character.", "error");
        } finally {
            setIsRemovingGold(false);
        }
    };

    const handleAcknowledgeGold = async () => {
        try {
            const res = await fetch(`${API_BASE_URL}/api/characters/${id}/acknowledge-gold-gift`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                }
            });

            if (res.ok) {
                setCharacter(prev => ({
                    ...prev,
                    data: { ...prev.data, gold_gifts: [] }
                }));
            }
        } catch (err) {
            console.error("Failed to acknowledge gold gift:", err);
        }
    };

    const handleBack = () => {
        const returnTo = location.state?.returnTo || new URLSearchParams(location.search).get('returnTo');
        if (typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
            navigate(returnTo);
            return;
        }

        if (window.history.length > 1) {
            navigate(-1);
        } else {
            navigate('/characters');
        }
    };

    const handleAcknowledgeItem = async (itemIndex) => {
        try {
            const res = await fetch(`${API_BASE_URL}/api/characters/${id}/acknowledge-item`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ item_index: itemIndex })
            });

            if (res.ok) {
                // Update local inventory
                const newInventory = inventoryItems.map((item, idx) => {
                    if (idx === itemIndex) {
                        return { ...item, is_new_gift: false };
                    }
                    return item;
                });
                setInventoryItems(newInventory);
            }
        } catch (err) {
            console.error("Failed to acknowledge item:", err);
        }
    };

    const updateNotes = async (newNotes) => {
        if (viewOnly || loading) return;
        const revision = ++notesRevisionRef.current;
        latestNotesRef.current = newNotes;
        setCharacter(prev => prev ? {
            ...prev,
            data: { ...prev.data, notes: newNotes }
        } : prev);

        const savePromise = notesSaveQueueRef.current
            .catch(() => false)
            .then(() => saveCharacter({ notes: newNotes }));
        notesSaveQueueRef.current = savePromise;

        if (await savePromise && notesRevisionRef.current === revision) {
            acknowledgedNotesRevisionRef.current = revision;
        }
    };

    const handleSaveLayout = (current, all) => {
        if (viewOnly || isLayoutLocked || loading) return;
        let layoutsToSave = all;
        if (hasSpellcasting) {
            layoutsToSave = { ...all };
            const layoutsWithSpellcasting = addSpellcastingAtBottom(all);
            Object.keys(DEFAULT_LAYOUTS).forEach(breakpoint => {
                const defaultItem = DEFAULT_LAYOUTS[breakpoint].find(
                    item => item.i === "spellcasting"
                );
                const breakpointLayout = all[breakpoint] || [];
                const spellcastingItem = breakpointLayout.find(
                    item => item.i === "spellcasting"
                );
                if (!spellcastingItem) {
                    layoutsToSave[breakpoint] = layoutsWithSpellcasting[breakpoint];
                } else if (
                    spellcastingItem.w < Math.min(
                        LAYOUT_CONSTRAINTS.spellcasting.minW,
                        defaultItem.w
                    ) ||
                    spellcastingItem.h < LAYOUT_CONSTRAINTS.spellcasting.minH
                ) {
                    layoutsToSave[breakpoint] = breakpointLayout.map(item =>
                        item.i === "spellcasting"
                            ? { ...item, w: defaultItem.w, h: defaultItem.h }
                            : item
                    );
                }
            });
        }
        setLayout(layoutsToSave);
        saveCharacter({ layout: layoutsToSave });
    };

    const handleDragStart = (e, index) => {
        setDraggedItemIndex(index);
        e.dataTransfer.effectAllowed = "move";
        // Required for Firefox
        e.dataTransfer.setData("text/plain", index);

        // Add a class for visual feedback
        e.target.classList.add('dragging');
    };

    const handleDragOver = (e, index) => {
        e.preventDefault();
        if (draggedItemIndex === null || draggedItemIndex === index) return;
        setDragOverItemIndex(index);
    };

    const handleDrop = (e, index) => {
        e.preventDefault();
        if (draggedItemIndex === null) return;

        const newItems = [...inventoryItems];
        // We need to map the filtered indices back to the original indices if we filter, 
        // but the user wants to reorder the *list* he sees. 
        // For simplicity, if we are in "All" filter, it's direct.
        // If we are in a sub-category, it gets complex. 
        // User said: "reorder them however they want... just like the various windows"
        // Most premium sheets only allow reordering when in "All" view or they reorder within the category.

        const draggedItem = newItems[draggedItemIndex];
        newItems.splice(draggedItemIndex, 1);
        newItems.splice(index, 0, draggedItem);

        setInventoryItems(newItems);
        saveCharacter({ inventory: newItems });

        setDraggedItemIndex(null);
        setDragOverItemIndex(null);
    };

    const handleDragEnd = (e) => {
        e.target.classList.remove('dragging');
        setDraggedItemIndex(null);
        setDragOverItemIndex(null);
    };

    const handleDismissLevelUp = () => {
        setShowLevelUpOverlay(false);
        setCharacter(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                data: {
                    ...prev.data,
                    level_up_pending: false,
                    level_one_pending: false
                }
            };
        });
        saveCharacter({
            level_up_pending: false,
            level_one_pending: false
        });
    };

    // --- Rich Rendering Components ---

    // --- Dynamic Feature Logic ---
    const availableFeatures = useMemo(() => {
        if (!character) return [];

        const allFeatures = [];
        const currentLevel = character.level;

        // 1. Add Class Features (Multiclass Support)
        const classLevels = character.data?.class_levels || [];
        classLevels.forEach(classEntry => {
            const classId = classEntry.class_name.toLowerCase();
            const classLevel = classEntry.level;
            const rules = allClassRules?.[classId];
            if (!rules?.features) return;
            Object.keys(rules.features).forEach(lvl => {
                if (parseInt(lvl) <= classLevel) {
                    allFeatures.push(...rules.features[lvl].map(f => ({
                        ...f,
                        id: `${classId}_${f.id}_${lvl}`,
                        source: `Class: ${rules.name}`,
                        level: lvl,
                        classId: classId,
                        classLevel: parseInt(lvl),
                        currentClassLevel: classEntry.level
                    })));
                }
            });
        });

        // 2. Add Subclass Features
        classLevels.forEach(classEntry => {
            const classId = classEntry.class_name.toLowerCase();
            const subclassId = classEntry.subclass;
            const rules = allClassRules?.[classId];

            if (!subclassId || !rules?.subclasses) return;

            const subclassInfo = rules.subclasses[subclassId];

            if (!subclassInfo?.features) return;

            Object.keys(subclassInfo.features).forEach(lvl => {
                if (parseInt(lvl) <= classEntry.level) {
                    allFeatures.push(
                        ...subclassInfo.features[lvl].map(f => ({
                            ...f,
                            source: `Subclass: ${subclassInfo.name}`,
                            level: lvl,
                            classId: classId,
                            classLevel: parseInt(lvl),
                            currentClassLevel: classEntry.level
                        }))
                    );
                }
            });
        });

        // 3. Add Species Features
        if (speciesRules?.features) {
            allFeatures.push(...speciesRules.features.map(feature => ({
                ...resolveSpeciesFeature(
                    feature,
                    speciesRules,
                    character.data?.species_variant
                ),
                source: 'Species'
            })));
        } else if (speciesRules?.traits) { // Backward compatibility for un-migrated species
            allFeatures.push(...speciesRules.traits.map((t, idx) => ({
                id: `species_trait_${idx}`,
                name: t.split('.')[0],
                description: t,
                source: 'Species'
            })));
        }

        // 4. Add Background & Origin Feat
        if (backgroundRules) {
            const choices = character.data?.choices;
            const bgFeat = choices?.background_feat;
            const bgBonus = choices?.background_bonus;

            allFeatures.push({
                id: 'background_feature',
                name: `Background: ${backgroundRules.name}`,
                description: backgroundRules.description || "No description available.",
                source: 'Background',
                details: {
                    "Skills": backgroundRules.skills?.join(", "),
                    "Tools": backgroundRules.tools,
                    "Stat Bonuses": bgBonus ? (
                        bgBonus.mode === '2_1'
                            ? `+2 ${bgBonus.plus2}, +1 ${bgBonus.plus1}`
                            : `+1 to ${backgroundRules.ability_scores?.join(", ")}`
                    ) : "Included in Base Stats"
                }
            });

            if (bgFeat) {
                allFeatures.push({
                    id: 'background_origin_feat',
                    name: `Origin Feat: ${bgFeat.name}`,
                    description: bgFeat.effects?.join("\n\n") || "No effects listed.",
                    source: 'Background Feat'
                });
            } else if (backgroundRules.feat) {
                allFeatures.push({
                    id: 'background_origin_feat_placeholder',
                    name: `Origin Feat: ${backgroundRules.feat}`,
                    description: "Select feat effects in character creation for full details.",
                    source: 'Background Feat'
                });
            }
        }

        // 5. Add Chosen Feats from feature choices
        const savedChoices = character.data?.featureChoices || {};
        Object.keys(savedChoices).forEach(choiceId => {
            if (choiceId.includes('feat_or_asi') || choiceId.includes('epic_boon')) {
                const choices = savedChoices[choiceId];
                const choiceArr = Array.isArray(choices) ? choices : (choices ? [choices] : []);

                const levelMatch = choiceId.match(/_(\d+)$/);
                const featLevel = levelMatch ? parseInt(levelMatch[1]) : 1;

                if (featLevel <= currentLevel) {
                    choiceArr.forEach(choiceName => {
                        const skipStats = ['Feat', 'Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma'];
                        if (skipStats.includes(choiceName)) return; // Skip ASI stats or placeholders

                        const pools = [...(ruleOptions.origin || []), ...(ruleOptions.general || []), ...(ruleOptions.epic_boon || [])];
                        const featData = pools.find(f => (f.name || f.id) === choiceName);

                        if (featData) {
                            allFeatures.push({
                                id: `chosen_feat_${choiceId}_${choiceName.replace(/\s+/g, '')}`,
                                name: `Feat: ${featData.name}`,
                                description: featData.description || (featData.effects ? featData.effects.join("\n\n") : ""),
                                source: 'Selected Feat',
                                level: featLevel.toString(),
                                details: featData.details || {},
                                effects: featData.effects,
                                prerequisite: featData.prerequisite
                            });
                        }
                    });
                }
            }
        });

        return allFeatures;
    }, [allClassRules, character, speciesRules, backgroundRules, ruleOptions]);

    const ac = useMemo(() => {
        if (!character) return 10;

        const dexMod = calculateModifier(character.data.abilities.dexterity);
        const featureArmorClass = resolveFeatureArmorClass(
            availableFeatures,
            inventoryItems,
            armorRules,
            character.data.abilities,
            character.data.ac_modifier || 0
        );
        if (featureArmorClass !== null) return featureArmorClass;

        let baseAC = 10;
        let dexBonus = dexMod;
        let shieldBonus = 0;

        const equippedArmor = inventoryItems.find(item => (
            item.equipped &&
            getArmorRulesForItem(item) &&
            getArmorRulesForItem(item).type !== "Shield"
        ));
        const equippedShield = inventoryItems.find(item => (
            item.equipped &&
            getArmorRulesForItem(item)?.type === "Shield"
        ));

        if (equippedShield) {
            shieldBonus = getArmorRulesForItem(equippedShield)?.bonus || 2;
        }

        if (equippedArmor) {
            const rules = getArmorRulesForItem(equippedArmor);
            baseAC = rules.baseAC;
            if (rules.dexLimit !== null) {
                dexBonus = Math.min(dexMod, rules.dexLimit);
            }
        }

        const acModifier = character.data.ac_modifier || 0;
        return baseAC + dexBonus + shieldBonus + acModifier;
    }, [character, inventoryItems, armorRules, availableFeatures]);

    const initiativeBonus = useMemo(() => {
        if (!character) return 0;

        const abilities = character.data?.abilities || {};
        const hasAlert = availableFeatures.some(feature =>
            /^(?:(?:origin )?feat:\s*)?alert$/i.test(feature.name || "")
        );
        const hasDreadAmbusher = availableFeatures.some(
            feature => feature.id === "gloom_stalker_dread_ambusher"
        );

        return (
            calculateModifier(abilities.dexterity ?? 10) +
            (hasAlert ? currentProficiencyBonus : 0) +
            (hasDreadAmbusher ? calculateModifier(abilities.wisdom ?? 10) : 0)
        );
    }, [character, availableFeatures, currentProficiencyBonus]);


    // --- Dynamic Defenses Logic ---
    const defenses = useMemo(
        () => resolveFeatureDefenses(availableFeatures, activeFeatures),
        [availableFeatures, activeFeatures]
    );

    const conditions = useMemo(() => character?.data?.conditions || { exhaustion: 0 }, [character]);

    const filteredFeatures = useMemo(() => {
        // Only show Class, Subclass, and Background features in the general widget
        const generalFeatures = availableFeatures.filter(f => f.source !== 'Species');

        if (featureFilter === "All") return generalFeatures;

        return generalFeatures.filter(f => {
            // Priority 1: Explicit Action field in details
            const explicitAction = f.details?.Action || f.details?.action;
            if (explicitAction) {
                const lowerAction = explicitAction.toLowerCase();
                if (featureFilter === "Action") return lowerAction === "action";
                if (featureFilter === "Bonus Action") return lowerAction === "bonus action";
                if (featureFilter === "Reaction") return lowerAction === "reaction";
                if (featureFilter === "Passive") return lowerAction === "passive";
            }

            // Priority 2: Fallback to smart text matching for legacy data
            const actionText = (f.summary || f.description || "").toLowerCase();
            if (featureFilter === "Action") return actionText.includes("action") && !actionText.includes("bonus action");
            if (featureFilter === "Bonus Action") return actionText.includes("bonus action");
            if (featureFilter === "Reaction") return actionText.includes("reaction");
            if (featureFilter === "Passive") {
                return !actionText.includes("action") && !actionText.includes("reaction") && !actionText.includes("bonus action");
            }
            return true;
        });
    }, [availableFeatures, featureFilter]);

    const toggleFeature = (id) => {
        setExpandedFeatures(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const toggleSpellSelection = (name, className, mode = "prepared") => {
        const scClasses = getSpellcastingClasses(character, allClassRules);
        const migratedSpells = migrateSpellsData(character.data.spells, scClasses);
        const classAvailableSpells = availableSpellsByClass?.[className] || {};
        const isAvailableForClass = Object.values(classAvailableSpells)
            .some(spells => spells.some(
                spell => spell.name === name && spell.available_for_selection !== false
            ));

        if (className === "wizard" && mode === "spellbook") {
            const spellbookList = migratedSpells.wizard_spellbook ? [...migratedSpells.wizard_spellbook] : [];
            const preparedList = migratedSpells.wizard ? [...migratedSpells.wizard] : [];

            const isCantrip = classAvailableSpells["0"]?.some(s => s.name === name);
            if (isCantrip) {
                const classData = scClasses.find(c => c.className === "wizard");
                const activeRules = classData?.rules || spellcastingRules;
                const activeLevel = classData?.level || character.level;
                const cantripsKnownLimit = resolveScalingValue(activeRules?.cantrips_known, activeLevel) || 0;
                const cantripsCount = preparedList.filter(n => classAvailableSpells["0"]?.some(s => s.name === n)).length;

                if (preparedList.includes(name)) {
                    migratedSpells.wizard = preparedList.filter(n => n !== name);
                } else if (isAvailableForClass && cantripsCount < cantripsKnownLimit) {
                    migratedSpells.wizard = [...preparedList, name];
                }
            } else {
                if (spellbookList.includes(name)) {
                    migratedSpells.wizard_spellbook = spellbookList.filter(n => n !== name);
                    migratedSpells.wizard = preparedList.filter(n => n !== name);
                } else if (isAvailableForClass) {
                    migratedSpells.wizard_spellbook = [...spellbookList, name];
                }
            }
            saveCharacter({ spells: migratedSpells });
            setCharacter(prev => ({ ...prev, data: { ...prev.data, spells: migratedSpells } }));
            return;
        }

        if (className === "wizard" && mode === "prepared") {
            const preparedList = migratedSpells.wizard ? [...migratedSpells.wizard] : [];
            const spellbookList = migratedSpells.wizard_spellbook ? [...migratedSpells.wizard_spellbook] : [];
            const isCantrip = classAvailableSpells["0"]?.some(s => s.name === name);

            if (isCantrip) {
                const classData = scClasses.find(c => c.className === "wizard");
                const activeRules = classData?.rules || spellcastingRules;
                const activeLevel = classData?.level || character.level;
                const cantripsKnownLimit = resolveScalingValue(activeRules?.cantrips_known, activeLevel) || 0;
                const cantripsCount = preparedList.filter(n => classAvailableSpells["0"]?.some(s => s.name === n)).length;

                if (preparedList.includes(name)) {
                    migratedSpells.wizard = preparedList.filter(n => n !== name);
                } else if (isAvailableForClass && cantripsCount < cantripsKnownLimit) {
                    migratedSpells.wizard = [...preparedList, name];
                }
            } else {
                if (!spellbookList.includes(name)) return;

                const classData = scClasses.find(c => c.className === "wizard");
                const activeRules = classData?.rules || spellcastingRules;
                const activeLevel = classData?.level || character.level;
                const spellsPreparedLimit = resolveScalingValue(activeRules?.spells_prepared, activeLevel) || 0;
                const cantripsCount = preparedList.filter(n => classAvailableSpells["0"]?.some(s => s.name === n)).length;
                const preparedCount = preparedList.length - cantripsCount;

                if (preparedList.includes(name)) {
                    migratedSpells.wizard = preparedList.filter(n => n !== name);
                } else if (preparedCount < spellsPreparedLimit) {
                    migratedSpells.wizard = [...preparedList, name];
                }
            }
            saveCharacter({ spells: migratedSpells });
            setCharacter(prev => ({ ...prev, data: { ...prev.data, spells: migratedSpells } }));
            return;
        }

        const currentList = migratedSpells[className] ? [...migratedSpells[className]] : [];

        if (currentList.includes(name)) {
            // Remove
            migratedSpells[className] = currentList.filter(n => n !== name);
            saveCharacter({ spells: migratedSpells });
            setCharacter(prev => ({ ...prev, data: { ...prev.data, spells: migratedSpells } }));
        } else {
            // Add
            if (!isAvailableForClass) return;
            const classData = scClasses.find(c => c.className === className);
            if (!classData) return;
            const activeRules = classData.rules;
            const activeLevel = classData.level;

            const cantripsKnownLimit = resolveScalingValue(activeRules.cantrips_known, activeLevel) || 0;
            const spellsPreparedLimit = resolveScalingValue(activeRules.spells_prepared, activeLevel) || 0;

            const cantripsCount = currentList.filter(n => {
                for (const lvl in classAvailableSpells) {
                    if (classAvailableSpells[lvl].some(s => s.name === n && lvl === "0")) return true;
                }
                return false;
            }).length;

            const preparedCount = currentList.length - cantripsCount;

            let isNewCantrip = false;
            if (classAvailableSpells["0"]?.some(s => s.name === name)) {
                isNewCantrip = true;
            }

            if (isNewCantrip) {
                if (cantripsCount >= cantripsKnownLimit) return;
            } else {
                if (preparedCount >= spellsPreparedLimit) return;
            }

            currentList.push(name);
            migratedSpells[className] = currentList;
            saveCharacter({ spells: migratedSpells });
            setCharacter(prev => ({ ...prev, data: { ...prev.data, spells: migratedSpells } }));
        }
    };

    // --- Dynamic Spellcasting Rule Resolution ---
    const spellcastingRules = useMemo(() => {
        if (!character || !allClassRules) return null;
        let rules = null;
        let source = null;
        const classLevels = character.data?.class_levels || [];

        // Check every class the character has
        for (const classEntry of classLevels) {
            const className = classEntry.class_name?.toLowerCase();
            const classData = allClassRules[className];
            if (!classData) continue;

            // Check subclass spellcasting
            const subclassName = classEntry.subclass?.toLowerCase();
            if (subclassName && classData.subclasses?.[subclassName]) {
                const subclassFeatures = classData.subclasses[subclassName].features;
                for (const level in subclassFeatures) {
                    const feature = subclassFeatures[level]
                        .find(f =>
                            f.name === "Spellcasting" ||
                            f.id?.includes("spellcasting")
                        );
                    if (feature?.details) {
                        rules = {
                            ...feature.details
                        };
                        source = "Subclass";
                        break;
                    }
                }
            }

            // Check normal class spellcasting
            if (!rules && classData.spellcasting) {
                rules = {
                    ...classData.spellcasting
                };
                source = "Class";
            }
            if (rules) break;
        }
        return rules
            ? {
                ...rules,
                source
            }
            : null;
    }, [allClassRules, character]);

    const hasSpellcasting = useMemo(() => {
        return spellcastingRules !== null;
    }, [spellcastingRules]);

    const gridLayouts = useMemo(() => {
        const activeLayouts = layout || DEFAULT_LAYOUTS;
        if (!characterLoaded || !hasSpellcasting) {
            return activeLayouts;
        }

        const spellcastingLayoutIsInvalid = Object.keys(DEFAULT_LAYOUTS).some(breakpoint => {
            const defaultItem = DEFAULT_LAYOUTS[breakpoint].find(
                item => item.i === "spellcasting"
            );
            const spellcastingItem = activeLayouts[breakpoint]?.find(
                item => item.i === "spellcasting"
            );
            return !spellcastingItem ||
                spellcastingItem.w < Math.min(
                    LAYOUT_CONSTRAINTS.spellcasting.minW,
                    defaultItem.w
                ) ||
                spellcastingItem.h < LAYOUT_CONSTRAINTS.spellcasting.minH;
        });

        if (
            spellcastingAvailabilityRef.current === false ||
            spellcastingLayoutIsInvalid
        ) {
            return addSpellcastingAtBottom(activeLayouts);
        }
        return activeLayouts;
    }, [characterLoaded, hasSpellcasting, layout]);

    useEffect(() => {
        if (!characterLoaded) return;

        const wasAvailable = spellcastingAvailabilityRef.current;
        spellcastingAvailabilityRef.current = hasSpellcasting;
        if (wasAvailable === false && hasSpellcasting) {
            spellcastingLayoutPendingRef.current = true;
        }
        if (!spellcastingLayoutPendingRef.current || !hasSpellcasting || !layout) return;

        const updatedLayouts = addSpellcastingAtBottom(layout);
        spellcastingLayoutPendingRef.current = false;
        setLayout(updatedLayouts);
        if (!viewOnly && !loading) {
            saveCharacter({ layout: updatedLayouts });
        }
    }, [characterLoaded, hasSpellcasting, layout, loading, saveCharacter, viewOnly]);

    if (loading) return <div className="loading-screen">Invoking the Character Sheet...</div>;

    if (error) {
        return (
            <div className="error-screen">
                <div className="error-card">
                    <h2>✧ Access Denied ✧</h2>
                    <p>{error}</p>
                    <button className="back-button" onClick={() => navigate("/")}>
                        Return to Characters Hub
                    </button>
                </div>
            </div>
        );
    }

    if (!character) return <div className="loading-screen">Character not found...</div>;

    return (
        <div className={`character-sheet-container premium-theme ${!isLayoutLocked ? "layout-unlocked" : ""} ${viewOnly ? "view-only-mode" : "edit-mode"}`}>
            {showTransferModal && (
                <div className="modal-overlay transfer-modal-overlay" onClick={() => setShowTransferModal(false)}>
                    <div className="transfer-modal card premium-theme" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h3><i className="fa-solid fa-gift"></i> Send Item</h3>
                            <button className="close-btn" onClick={() => setShowTransferModal(false)}>✕</button>
                        </div>
                        <div className="transfer-target-list">
                            <p className="notice">Select a recipient in <strong>{activeSession.run.title}</strong>:</p>
                            <div
                                className="recipient-option"
                                onClick={() => transferItem(itemToTransfer.originalIndex, 'vault')}
                            >
                                <div className="recipient-info">
                                    <span className="char-name"><i className="fa-solid fa-box-open"></i> Party Vault</span>
                                    <span className="owner-name">Available for party members to claim</span>
                                </div>
                                <i className="fa-solid fa-chevron-right"></i>
                            </div>
                            {sessionParticipants.map(participant => (
                                <div
                                    key={participant.character.id}
                                    className="recipient-option"
                                    onClick={() => transferItem(itemToTransfer.originalIndex, participant.character.id)}
                                >
                                    <div className="recipient-info">
                                        <span className="char-name">{participant.character.name}</span>
                                        <span className="owner-name">Owner: {participant.username}</span>
                                    </div>
                                    <i className="fa-solid fa-chevron-right"></i>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}


            <BackToTop />
            <div className="sheet-top-bar">
                <div className="top-bar-left">
                    <button onClick={handleBack} className="back-button">
                        <i className="fa-solid fa-arrow-left"></i> Back
                    </button>
                    {profileReadOnly && (
                        <span className="profile-character-readonly-label">Read-only profile view</span>
                    )}
                    {!profileReadOnly && (isOwner || isAdmin || isDM) && (
                        <button
                            className="mode-toggle-btn"
                            onClick={() => navigate(isEditMode ? `/characters/${id}` : `/characters/${id}/edit`, { replace: true })}
                        >
                            {isEditMode ? "👁 Switch to View Mode" : "✎ Switch to Edit Mode"}
                        </button>
                    )}
                    {!profileReadOnly && (isOwner || isAdmin) && activeSession && (
                        <button
                            className="hosted-run-link-btn"
                            onClick={() => navigate(`/hosting/${activeSession.id}`)}
                            title={`Open Hosted Run: ${activeSession.run.title}`}
                        >
                            <i className="fa-solid fa-dungeon" aria-hidden="true"></i>
                            <span>Hosted Run: {activeSession.run.title}</span>
                        </button>
                    )}
                </div>

                <div className="top-bar-right">
                    {!profileReadOnly && (isOwner || isAdmin) && (
                        <button
                            className={`privacy-toggle-btn ${character.is_private ? 'is-private' : 'is-public'}`}
                            onClick={togglePrivacy}
                            title={character.is_private ? "Character is Private" : "Character is Public"}
                        >
                            {character.is_private ? "🔒 Private" : "🔓 Public"}
                        </button>
                    )}

                    {!viewOnly && (
                        <button
                            onClick={() => setIsLayoutLocked(!isLayoutLocked)}
                            className={`lock-button ${isLayoutLocked ? "locked" : "unlocked"}`}
                        >
                            {isLayoutLocked ? "🔒 Unlock Layout" : "🔓 Lock & Save Layout"}
                        </button>
                    )}
                </div>
            </div>

            <ResponsiveGridLayout
                className="layout"
                layouts={gridLayouts}
                breakpoints={{ lg: 1200, md: 996, sm: 768, xs: 480, xxs: 0 }}
                cols={{ lg: 12, md: 10, sm: 6, xs: 4, xxs: 2 }}
                rowHeight={30}
                margin={[40, 40]}
                compactType="vertical"
                preventCollision={false}
                isDraggable={!isLayoutLocked && !viewOnly}
                isResizable={!isLayoutLocked && !viewOnly}
                onLayoutChange={handleSaveLayout}
            >
                <div key="header" className="widget card header-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <div className="header-content">
                        <div className="header-main">
                            <div>
                                {!viewOnly && isEditingName ? (
                                    <div className="char-name-edit-container">
                                        <input
                                            className="char-name-input"
                                            type="text"
                                            value={nameInput}
                                            autoFocus
                                            maxLength={30}
                                            onChange={e => setNameInput(e.target.value)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter') handleRenameName(nameInput);
                                                if (e.key === 'Escape') setIsEditingName(false);
                                            }}
                                        />
                                        <span className="level-badge">Lvl {character.level}</span>
                                        <div className="char-name-actions">
                                            <button className="icon-btn save" onClick={() => handleRenameName(nameInput)} title="Save Name"><i className="fa-solid fa-check"></i></button>
                                            <button className="icon-btn cancel" onClick={() => setIsEditingName(false)} title="Cancel"><i className="fa-solid fa-xmark"></i></button>
                                        </div>
                                    </div>
                                ) : (
                                    <h2
                                        className={!viewOnly ? 'char-name-editable' : ''}
                                        onClick={() => {
                                            if (!viewOnly) {
                                                setNameInput(character.name);
                                                setIsEditingName(true);
                                            }
                                        }}
                                        title={!viewOnly ? 'Click to rename' : ''}
                                    >
                                        {character.name} <span className="level-badge">Lvl {character.level}</span>
                                        {!viewOnly && <i className="fa-solid fa-pen-to-square char-name-edit-icon"></i>}
                                    </h2>
                                )}
                                <div
                                    className={`xp-bar-container ${!viewOnly ? "editable" : ""}`}
                                    onClick={() => !viewOnly && setShowXpEditor(true)}
                                    style={{ cursor: viewOnly ? "default" : "pointer" }}
                                    title={viewOnly ? "" : "Edit Experience"}
                                >
                                    <span className="xp-text">XP: {xp} / {XP_THRESHOLDS[character.level + 1] || "MAX"}</span>
                                    {character.level < 20 && (
                                        <div className="xp-progress-bg">
                                            <div
                                                className="xp-progress-fill"
                                                style={{ width: `${Math.min(100, (xp / XP_THRESHOLDS[character.level + 1]) * 100)}%` }}
                                            ></div>
                                        </div>
                                    )}
                                    {!viewOnly && (
                                        <span className="xp-edit-hint">
                                            <i className="fa-solid fa-pen-to-square"></i> Click to edit XP
                                        </span>
                                    )}
                                </div>
                            </div>
                            <div className="header-actions">
                                <button
                                    className={`heroic-inspiration-btn ${character.data?.heroicInspiration ? "active" : ""} ${viewOnly ? "view-only" : ""}`}
                                    onClick={() => !viewOnly && toggleHeroicInspiration()}
                                    disabled={viewOnly}
                                    title={
                                        viewOnly
                                            ? "Heroic Inspiration"
                                            : character.data?.heroicInspiration
                                                ? "You have Heroic Inspiration - click to remove it"
                                                : "Click to gain Heroic Inspiration"
                                    }
                                >
                                    <i className={`fa-solid ${character.data?.heroicInspiration ? "fa-star" : "fa-star-half-stroke"}`}></i>
                                    <span>Heroic Inspiration</span>
                                </button>
                                {!viewOnly && (
                                    <button
                                        className="rest-trigger-btn"
                                        onClick={() => setShowRestOverlay(true)}
                                    >
                                        <i className="fa-solid fa-campground"></i> Take a Rest
                                    </button>
                                )}
                                {character?.level < 20 && (isOwner || isAdmin) && (
                                    <button
                                        className={`levelup-button ${xp >= (XP_THRESHOLDS[character.level + 1] || 0) ? "available" : "locked"}`}
                                        onClick={openLevelUpSelection}
                                        disabled={xp < (XP_THRESHOLDS[character.level + 1] || 0)}
                                    >
                                        {xp >= (XP_THRESHOLDS[character.level + 1] || 0) ? "✧ LEVEL UP ✧" : "Level Up"}
                                    </button>
                                )}
                            </div>
                        </div>
                        <div className="header-details">
                            {character.data.class_levels?.map((cls, index) => (
                                <span key={index} className="detail-pill class-pill">
                                    {cls.class_name} {cls.level}
                                </span>
                            ))}
                            <span className="detail-pill proficiency-bonus-pill">
                                Proficiency Bonus <strong>+{currentProficiencyBonus}</strong>
                            </span>
                            <span className="detail-pill species-pill">
                                {character.data.species}
                                {character.data.species_variant ? ` (${character.data.species_variant})` : ""} |
                                {character.data.size || speciesRules?.size || "Medium"} |
                                {speciesRules?.speed || "30 ft."}
                            </span>
                            <span className="detail-pill background-pill">{character.data.background}</span>
                        </div>
                        <div className="header-proficiencies">
                            {character.data.proficiencies && (
                                <>
                                    {character.data.proficiencies.armor?.length > 0 && (
                                        <div className="proficiency-group">
                                            <span className="proficiency-label">Armor:</span>
                                            <span>{character.data.proficiencies.armor.join(", ")}</span>
                                        </div>
                                    )}
                                    {character.data.proficiencies.weapons?.length > 0 && (
                                        <div className="proficiency-group">
                                            <span className="proficiency-label">Weapons:</span>
                                            <span>{character.data.proficiencies.weapons.join(", ")}</span>
                                        </div>
                                    )}
                                    {character.data.proficiencies.tools?.length > 0 && (
                                        <div className="proficiency-group">
                                            <span className="proficiency-label">Tools:</span>
                                            <span>{character.data.proficiencies.tools.join(", ")}</span>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                        {(defenses.resistances.length > 0 || defenses.immunities.length > 0 || conditions.exhaustion > 0) && (
                            <div className="header-defenses">
                                {(defenses.resistances.length > 0 || defenses.immunities.length > 0) && (
                                    <>
                                        {defenses.resistances.length > 0 && (
                                            <div className="defense-group">
                                                <span className="defense-label">Resists:</span>
                                                <div className="defense-tags">
                                                    {defenses.resistances.map(r => <span key={r} className="defense-tag">{r}</span>)}
                                                </div>
                                            </div>
                                        )}
                                        {defenses.immunities.length > 0 && (
                                            <div className="defense-group">
                                                <span className="defense-label">Immune:</span>
                                                <div className="defense-tags">
                                                    {defenses.immunities.map(i => <span key={i} className="defense-tag immunity">{i}</span>)}
                                                </div>
                                            </div>
                                        )}
                                    </>
                                )}
                                {conditions.exhaustion > 0 && (
                                    <div className="defense-group conditions-group">
                                        <span className="defense-label">Conditions:</span>
                                        <div className="defense-tags">
                                            <span className="defense-tag condition exhaustion">Exhaustion (Level {conditions.exhaustion})</span>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                <div key="hp" className="widget card hp-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <div className="hp-content">
                        <h3>Hit Points</h3>
                        <div className={`hp-main ${!viewOnly ? "has-hp-hint" : ""} ${currentHp <= 0 ? "has-death-saves" : ""}`}>
                            {currentHp <= 0 && (
                                <div className="death-save-tracker">
                                    {deathSaves.failures >= 3 || deathSaves.successes >= 3 ? (
                                        <div
                                            className={`death-save-outcome ${deathSaves.failures >= 3 ? "dead" : "stable"}`}
                                            role="status"
                                        >
                                            <i
                                                className={`fa-solid ${deathSaves.failures >= 3 ? "fa-skull" : "fa-shield-heart"}`}
                                                aria-hidden="true"
                                            />
                                            <span>{deathSaves.failures >= 3 ? "Dead" : "Stable"}</span>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="death-save-row">
                                                <span
                                                    className="death-save-label"
                                                    data-tooltip="Successful Death Saving Throw"
                                                >
                                                    S.D.S.T.
                                                </span>
                                                <div className="death-save-controls">
                                                    <span
                                                        id="death-save-successes"
                                                        className="death-save-count"
                                                        aria-label={`Successful Death Saving Throws: ${deathSaves.successes}`}
                                                    >
                                                        {deathSaves.successes}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="death-save-button success"
                                                        data-tooltip={
                                                            viewOnly
                                                                ? "Only the character owner can record this save"
                                                                : "Record a successful death save"
                                                        }
                                                        aria-label="Record a successful death saving throw"
                                                        disabled={viewOnly}
                                                        onClick={() => updateDeathSave("successes")}
                                                    >
                                                        ✓
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="death-save-row">
                                                <span
                                                    className="death-save-label"
                                                    data-tooltip="Failed Death Saving Throw"
                                                >
                                                    F.D.S.T.
                                                </span>
                                                <div className="death-save-controls">
                                                    <span
                                                        id="death-save-failures"
                                                        className="death-save-count"
                                                        aria-label={`Failed Death Saving Throws: ${deathSaves.failures}`}
                                                    >
                                                        {deathSaves.failures}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="death-save-button failure"
                                                        data-tooltip={
                                                            viewOnly
                                                                ? "Only the character owner can record this save"
                                                                : "Record a failed death save"
                                                        }
                                                        aria-label="Record a failed death saving throw"
                                                        disabled={viewOnly}
                                                        onClick={() => updateDeathSave("failures")}
                                                    >
                                                        ✕
                                                    </button>
                                                </div>
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}
                            {viewOnly ? (
                                <span className="hp-current-view">{currentHp}</span>
                            ) : (
                                <div className="hp-current-control">
                                    <small className="hp-current-hint" hidden={!showHpHint}>
                                        Use +, -, *, or / to calculate HP, then press Enter to apply.
                                    </small>
                                    <input
                                        ref={hpInputRef}
                                        type="text"
                                        inputMode="decimal"
                                        maxLength={7}
                                        value={currentHpInput}
                                        onChange={(e) => setCurrentHpInput(e.target.value.slice(0, 7))}
                                        onClick={() => setShowHpHint(true)}
                                        onFocus={() => setShowHpHint(true)}
                                        onBlur={() => setShowHpHint(false)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                commitCurrentHpInput();
                                            }
                                        }}
                                        className="hp-current-input"
                                        aria-label="Current hit points; enter a number or calculation and press Enter"
                                    />
                                </div>
                            )}
                            <span
                                className="hp-sep"
                                onClick={() => !viewOnly && setStatModConfig({
                                    isOpen: true,
                                    type: "hp_max",
                                    statKey: null,
                                    value: maxHpModifier,
                                    label: "Max HP Modifier"
                                })}
                            >/</span>
                            <span className={`hp-max ${!viewOnly ? 'clickable' : ''}`} onClick={() => !viewOnly && setStatModConfig({
                                isOpen: true,
                                type: "hp_max",
                                statKey: null,
                                value: maxHpModifier,
                                label: "Max HP Modifier"
                            })}>
                                {effectiveMaxHp}
                            </span>
                            <div
                                className={`temp-hp-control ${temporaryHp !== 0 ? "active" : ""}`}
                                title="Damage is applied to Temporary Hit Points before Current Hit Points."
                            >
                                {viewOnly ? (
                                    <span className="temp-hp-value">{temporaryHp}</span>
                                ) : (
                                    <input
                                        type="text"
                                        inputMode="text"
                                        maxLength={7}
                                        value={temporaryHpInput}
                                        onChange={(event) => {
                                            const sanitized = event.target.value
                                                .replace(/[^0-9+\-*/]/g, "")
                                                .slice(0, 7);
                                            setTemporaryHpInput(sanitized);
                                        }}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                                event.preventDefault();
                                                commitTemporaryHpInput();
                                            }
                                        }}
                                        className="temp-hp-input"
                                        aria-label="Temporary Hit Points; enter a number or calculation and press Enter"
                                    />
                                )}
                                <span className="temp-hp-label">TEMP HP</span>
                            </div>
                            <div className={`ac-display ${!viewOnly ? "editable" : ""}`} title={viewOnly ? "Armor Class" : "Click to edit Armor Class"}>
                                <div
                                    className={`ac-shield ${!viewOnly ? 'clickable' : ''}`}
                                    onClick={() => !viewOnly && setStatModConfig({
                                        isOpen: true,
                                        type: "ac",
                                        statKey: null,
                                        value: character.data.ac_modifier || 0,
                                        label: "Armor Class Modifier"
                                    })}
                                >
                                    <span className="ac-value">{ac}</span>
                                    <span className="ac-label">AC</span>
                                </div>
                                <div
                                    className="initiative-display"
                                    title="Initiative modifier"
                                    aria-label={`Initiative modifier: ${initiativeBonus >= 0 ? "+" : ""}${initiativeBonus}`}
                                >
                                    <span className="initiative-value">
                                        {initiativeBonus >= 0 ? "+" : ""}{initiativeBonus}
                                    </span>
                                    <span className="initiative-label">INIT</span>
                                </div>
                            </div>
                        </div>
                        {/* Old HP Modifier UI Removed */}
                    </div>
                </div>

                <div key="abilities" className="widget card abilities-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <h3>Abilities</h3>
                    <div className="ability-grid">
                        {ABILITY_SCORES.map(({ name, key }) => {
                            const score = character.data?.abilities?.[key] ?? 10;
                            const mod = calculateModifier(score);
                            const hasAdvantage = featureGrantsAdvantage(
                                availableFeatures,
                                activeFeatures,
                                "ability_check",
                                key
                            );
                            return (
                                <div
                                    key={key}
                                    className={`ability-box ${hasAdvantage ? 'has-adv' : ''} ${!viewOnly ? 'clickable' : ''}`}
                                    onClick={() => !viewOnly && setStatModConfig({
                                        isOpen: true,
                                        type: "ability",
                                        statKey: key,
                                        value: score,
                                        label: name
                                    })}
                                >
                                    <span className="ability-name">{name.slice(0, 3).toUpperCase()}</span>
                                    <span className="ability-mod">{mod >= 0 ? "+" : ""}{mod}</span>
                                    <span className="ability-score">{score}</span>
                                    {hasAdvantage && <div className="adv-indicator" title="Advantage from an active feature">✧ ADV</div>}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div key="saves" className="widget card saves-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <h3>Saving Throws</h3>
                    <div className="saves-list">
                        {ABILITY_SCORES.map(({ name, key }) => {
                            const score = character.data?.abilities?.[key] ?? 10;
                            const base = calculateModifier(score);
                            const isProficient = proficientSaves.includes(key);
                            const total = base + (isProficient ? currentProficiencyBonus : 0);
                            const advantageSources = resolveFeatureAdvantageSources(
                                availableFeatures,
                                activeFeatures,
                                "saving_throw",
                                key
                            );
                            const hasAdvantage = advantageSources.length > 0;
                            const advantageTooltip = advantageSources
                                .map(({ featureName, note }) =>
                                    `Advantage from ${featureName}${note ? `. ${note}` : "."}`
                                )
                                .join("\n");
                            return (
                                <div key={key} className={`save-row ${hasAdvantage ? 'has-adv' : ''}`}>
                                    <span
                                        className={`prof-dot ${isProficient ? "fill" : ""}`}
                                        onClick={() => !viewOnly && toggleSaveProficiency(key)}
                                        title={viewOnly ? "" : "Toggle saving throw proficiency"}
                                    ></span>
                                    <span className="save-name">{name}</span>
                                    <span className="save-total">
                                        {total >= 0 ? "+" : ""}{total}
                                        {hasAdvantage && (
                                            <span className="save-advantage">
                                                <span className="adv-note">Advantage</span>
                                                <span
                                                    className="advantage-info-icon"
                                                    role="img"
                                                    aria-label={advantageTooltip}
                                                    title={advantageTooltip}
                                                    tabIndex={0}
                                                >
                                                    i
                                                </span>
                                            </span>
                                        )}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div key="skills" className="widget card skills-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <h3>Skills</h3>
                    <div className="skills-container scrollable">
                        {SKILL_LIST.map(skill => {
                            const isProficient = skills[skill.key] ?? false;
                            const isExpertise = character.data?.skillExpertise?.[skill.key] ?? false;
                            const abilityScore = character.data.abilities[skill.ability];
                            const mod = calculateModifier(abilityScore);
                            const proficiencyMultiplier = isExpertise ? 2 : (isProficient ? 1 : 0);
                            const bonus = mod + (currentProficiencyBonus * proficiencyMultiplier);

                            // Check if this skill is from the background
                            const bgSkills = (character.data?.choices?.background_skills || []).map(s => s.toLowerCase().replace(/\s+/g, '_'));
                            const isFromBackground = bgSkills.includes(skill.key);

                            return (
                                <div
                                    key={skill.key}
                                    className={`skill-row ${isFromBackground || viewOnly ? 'is-locked' : ''}`}
                                    title={isFromBackground ? `Gained from background (${character.data.background})` : ""}
                                >
                                    <span
                                        className={`prof-toggle ${isProficient ? "is-prof" : ""} ${isFromBackground || viewOnly ? "locked" : ""}`}
                                        onClick={() => !isFromBackground && !viewOnly && toggleSkillProficiency(skill.key)}
                                    >
                                        {(isFromBackground || viewOnly) && <span className="lock-icon-tiny">🔒</span>}
                                    </span>
                                    <span className="skill-name">{skill.name}</span>
                                    <span className="skill-bonus">
                                        {bonus >= 0 ? "+" : ""}{bonus}
                                    </span>
                                    {isProficient && (
                                        <button
                                            type="button"
                                            className={`expertise-toggle ${isExpertise ? "is-expertise" : ""}`}
                                            onClick={() => !viewOnly && toggleSkillExpertise(skill.key)}
                                            title={
                                                isExpertise
                                                    ? "Remove Expertise"
                                                    : "Grant Expertise"
                                            }
                                            disabled={viewOnly}
                                        >
                                            ✦
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div key="features" className="widget card features-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <div className="features-header">
                        <h3>Features</h3>
                        <div className="feature-tabs">
                            {["All", "Action", "Bonus Action", "Reaction", "Passive"].map(t => (
                                <button
                                    key={t}
                                    onClick={() => setFeatureFilter(t)}
                                    className={featureFilter === t ? "active" : ""}
                                >
                                    {t}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="features-container scrollable">
                        {filteredFeatures.map(f => (
                            <RichFeature
                                key={f.id}
                                feature={f}
                                isExpanded={expandedFeatures[f.id]}
                                onToggle={toggleFeature}
                                level={character.level}
                                isActive={activeFeatures.includes(f.id)}
                                onActivate={toggleFeatureActive}
                                currentUses={featureUses[f.id]}
                                characterData={character}
                                classRules={classRules}
                                allClassRules={allClassRules}
                                ruleOptions={ruleOptions}
                                featureChoices={featureChoices}
                                onUpdateChoice={(feature, options, choiceMode = {}) =>
                                    setChoiceOverlay({ isOpen: true, feature, options, ...choiceMode })
                                }
                                featureChoiceChangeTokens={featureChoiceChangeTokens}
                                onAcceptRestChoiceChange={openRestChoiceChange}
                                onDismissRestChoiceChange={dismissRestChoiceChange}
                                featureNotes={featureNotes}
                                setFeatureNotes={setFeatureNotes}
                                availableSpells={availableSpells}
                                availableSpellsByClass={availableSpellsByClass}
                                viewOnly={viewOnly}
                                isAuthorized={isAuthorized}
                            />
                        ))}
                    </div>
                </div>

                <div key="species" className="widget card species-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <h3>
                        Species: {character.data.species}
                        {character.data.species_variant && ` — ${character.data.species_variant}`}
                    </h3>
                    <div className="species-info-content scrollable">
                        {speciesRules?.summary && <p className="species-lore-summary">{speciesRules.summary}</p>}
                        <div className="species-traits-list">
                            {availableFeatures.filter(f => f.source === 'Species').map(f => (
                                <RichFeature
                                    key={f.id}
                                    feature={f}
                                    isExpanded={expandedFeatures[f.id]}
                                    onToggle={toggleFeature}
                                    level={character.level}
                                    isActive={activeFeatures.includes(f.id)}
                                    onActivate={toggleFeatureActive}
                                    currentUses={featureUses[f.id]}
                                    characterData={character}
                                    classRules={classRules}
                                    allClassRules={allClassRules}
                                    ruleOptions={ruleOptions}
                                    featureChoices={featureChoices}
                                    onUpdateChoice={(feature, options, choiceMode = {}) =>
                                        setChoiceOverlay({ isOpen: true, feature, options, ...choiceMode })
                                    }
                                    featureChoiceChangeTokens={featureChoiceChangeTokens}
                                    onAcceptRestChoiceChange={openRestChoiceChange}
                                    onDismissRestChoiceChange={dismissRestChoiceChange}
                                    featureNotes={featureNotes}
                                    setFeatureNotes={setFeatureNotes}
                                    availableSpells={availableSpells}
                                    availableSpellsByClass={availableSpellsByClass}
                                    viewOnly={viewOnly}
                                    isAuthorized={isAuthorized}
                                />
                            ))}
                        </div>
                    </div>
                </div>

                <div key="combat" className="widget card combat-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <h3>Combat Actions</h3>
                    <div className="scrollable">
                        <CombatWidget
                            character={character}
                            inventory={inventoryItems}
                            features={availableFeatures}
                            profBonus={currentProficiencyBonus}
                            weaponRules={weaponRules}
                            activeFeatures={activeFeatures}
                            viewOnly={viewOnly}
                        />
                    </div>
                </div>

                <div key="notes" className="widget card notes-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <NotesWidget
                        notes={character.data.notes || []}
                        onUpdateNotes={updateNotes}
                        isEditMode={isEditMode}
                        viewOnly={viewOnly}
                    />
                </div>

                <div key="inventory" className="widget card inventory-widget">
                    {!isLayoutLocked && <div className="widget-handle">⠿</div>}
                    <div className="inventory-header-row">
                        <h3>Inventory</h3>
                        <div className="search-wrapper inventory-search" style={{ margin: '0 15px', flex: 1 }}>
                            <input
                                type="text"
                                className="search-input"
                                placeholder="Search inventory..."
                                value={character.data.inventorySearchTerm || ""}
                                onChange={(e) => {
                                    const term = e.target.value;
                                    setCharacter(prev => ({ ...prev, data: { ...prev.data, inventorySearchTerm: term } }));
                                }}
                            />
                            <i className="fa-solid fa-magnifying-glass"></i>
                        </div>
                        <div
                            className={`gold-box ${canManageGold ? "gold-box-interactive" : ""}`}
                            onClick={openGoldActions}
                            onKeyDown={event => {
                                if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault();
                                    openGoldActions();
                                }
                            }}
                            role={canManageGold ? "button" : undefined}
                            tabIndex={canManageGold ? 0 : undefined}
                            aria-label={canManageGold ? "Manage inventory gold" : undefined}
                        >
                            <i className="fa-solid fa-coins"></i> Gold: {gold} GP
                            {canManageGold && (
                                <i className={`fa-solid ${isHostedRunGoldManager && !(isOwner && isEditMode) ? "fa-plus" : activeSession ? "fa-right-left" : "fa-minus"} transfer-hint-icon`}></i>
                            )}
                        </div>
                        <div className="inv-tabs">
                            {Object.keys(groupedInventory).map(cat => (
                                <button
                                    key={cat}
                                    onClick={() => setInventoryFilter(cat)}
                                    className={inventoryFilter === cat ? "active" : ""}
                                >
                                    {cat}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="inventory-container scrollable">
                        {displayedItems.map((item, idx) => (
                            <div
                                key={idx}
                                id={`inv-item-${item.originalIndex}`}
                                className={`inventory-row ${item.is_new_gift ? 'is-gift' : ''} ${dragOverItemIndex === idx ? 'drag-over' : ''} ${draggedItemIndex === idx ? 'is-dragging' : ''}`}
                                draggable={inventoryFilter === "All"}
                                onDragStart={(e) => handleDragStart(e, idx)}
                                onDragOver={(e) => handleDragOver(e, idx)}
                                onDrop={(e) => handleDrop(e, idx)}
                                onDragEnd={handleDragEnd}
                            >
                                <div className="inv-item-info">
                                    <span className="drag-handle">⠿</span>
                                    <div className="item-name-stack">
                                        <div className="name-row">
                                            <span className="item-name">{item.name}</span>
                                            {item.is_new_gift && <span className="gift-badge">🎁 GIFT</span>}
                                        </div>
                                        {item.is_new_gift && (
                                            <span className="gift-source">From {item.from_character_name}</span>
                                        )}
                                    </div>
                                    {item.quantity > 1 && <span className="item-qty">x{item.quantity}</span>}
                                    <span className="item-cat-tag">{item.category}</span>
                                    {item.equipped && <span className="equipped-tag">E</span>}
                                </div>
                                <div className="inv-item-actions">
                                    {item.is_new_gift && isOwner && (
                                        <button
                                            className="acknowledge-btn"
                                            onClick={() => handleAcknowledgeItem(item.originalIndex)}
                                        >
                                            Accept
                                        </button>
                                    )}
                                    {!viewOnly && item.category === "Armor" && (
                                        <button
                                            className={`equip-btn ${item.equipped ? 'equipped' : ''}`}
                                            onClick={() => toggleEquip(item)}
                                        >
                                            {item.equipped ? "Unequip" : "Equip"}
                                        </button>
                                    )}
                                    {isAuthorized && activeSession && (
                                        <button
                                            className="send-item-btn"
                                            title="Send to another character or the Party Vault"
                                            onClick={() => {
                                                setItemToTransfer({ ...item, originalIndex: item.originalIndex });
                                                setShowTransferModal(true);
                                            }}
                                        >
                                            <i className="fa-solid fa-paper-plane"></i>
                                        </button>
                                    )}
                                    {!viewOnly && hasSpellcasting && availableSpellsByClass &&
                                        getInventorySpellItemDetails(item, armorRules) && (
                                            <button
                                                className="manage-spells-btn inventory-spell-button"
                                                type="button"
                                                title="Choose a spell for this item"
                                                aria-label={`Choose a spell for ${item.name}`}
                                                onClick={() => openInventorySpellSelector(item)}
                                            >
                                                📖
                                            </button>
                                        )}
                                    {!viewOnly && <button className="del-btn" onClick={() => removeFromInventory(item.originalIndex)}>✕</button>}
                                </div>
                            </div>
                        ))}
                        {inventoryFilter !== "All" && (
                            <div className="inv-reorder-hint">
                                * Reordering is only available in the "All" view.
                            </div>
                        )}
                    </div>
                </div>
                {
                    hasSpellcasting && spellcastingRules && (
                        <div
                            key="spellcasting"
                            data-grid={{ x: 0, y: 0, w: 12, h: 12, minH: LAYOUT_CONSTRAINTS.spellcasting.minH }}
                            className="widget card spellcasting-widget"
                        >
                            <SpellcastingWidget
                                hasSpellcasting={hasSpellcasting}
                                spellcastingRules={spellcastingRules}
                                spellSlotsRules={spellSlotsRules}
                                character={character}
                                availableSpells={availableSpells}
                                availableSpellsByClass={availableSpellsByClass}
                                isLayoutLocked={isLayoutLocked}
                                currentProficiencyBonus={currentProficiencyBonus}
                                onOpenOverlay={() => { setShowSpellOverlay(true); setSpellOverlayMinimized(false); }}
                                viewOnly={viewOnly}
                                spellSlotsCurrent={spellSlotsCurrent}
                                setSpellSlotsCurrent={setSpellSlotsCurrent}
                                addAlert={addAlert}
                                saveCharacter={saveCharacter}
                            />
                        </div>
                    )
                }
            </ResponsiveGridLayout >

            {(isOwner || isAdmin) && (
                <LevelUpOverlay
                    show={showLevelUpOverlay}
                    minimized={levelUpMinimized}
                    character={character}
                    previousLevel={previousLevel}
                    leveledUpClass={levelUpClass}
                    availableFeatures={availableFeatures}
                    onClose={handleDismissLevelUp}
                    onMinimize={() => setLevelUpMinimized(true)}
                    onRestore={() => setLevelUpMinimized(false)}
                    onOpenSpells={() => setShowSpellOverlay(true)}
                    spellcastingRules={classRules?.spellcasting}
                    featureUses={featureUses}
                    activeFeatures={activeFeatures}
                    onToggleFeature={toggleFeatureActive}
                    featureChoices={featureChoices}
                    onUpdateChoice={(feat, options, choiceMode = {}) => {
                        if (levelUpMinimized) setLevelUpMinimized(false);
                        setChoiceOverlay({ isOpen: true, feature: feat, options, ...choiceMode });
                    }}
                    resolveOptionsForFeature={(feat) =>
                        resolveOptionsForFeature(
                            feat,
                            character,
                            classRules,
                            allClassRules,
                            ruleOptions,
                            availableSpells,
                            availableSpellsByClass
                        )
                    }
                    classRules={classRules}
                    allClassRules={allClassRules}
                    ruleOptions={ruleOptions}
                />
            )
            }

            <SpellOverlay
                show={showSpellOverlay}
                minimized={spellOverlayMinimized}
                onClose={() => {
                    setShowSpellOverlay(false);
                    setSpellOverlayPreviewMode(false);
                }}
                onMinimize={() => setSpellOverlayMinimized(true)}
                onRestore={() => setSpellOverlayMinimized(false)}
                availableSpellsByClass={availableSpellsByClass}
                character={spellOverlayPreviewMode ? { ...character, level: previewLevel, data: { ...character.data, spells: previewSpells } } : character}
                spellcastingRules={spellcastingRules}
                spellSlotsRules={spellSlotsRules}
                allClassRules={allClassRules}
                onToggleSpell={spellOverlayPreviewMode ? (name, className) => {
                    setPreviewSpells(prev => {
                        const migrated = migrateSpellsData(prev, getSpellcastingClasses(character, allClassRules));
                        const current = migrated[className] || [];
                        if (current.includes(name)) { migrated[className] = current.filter(n => n !== name); }
                        else { migrated[className] = [...current, name]; }
                        return migrated;
                    });
                } : toggleSpellSelection}
            />

            {inventorySpellItem && inventorySpellItemDetails && (
                <div
                    className="inventory-spell-overlay"
                    onClick={event => {
                        if (event.target === event.currentTarget) {
                            setInventorySpellItemIndex(null);
                            setInventorySpellChoice("");
                        }
                    }}
                >
                    <div
                        className="inventory-spell-picker"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="inventory-spell-picker-title"
                    >
                        <h2 id="inventory-spell-picker-title">Choose an Item Spell</h2>
                        <p>{inventorySpellItem.name}</p>
                        {inventorySpellOptions.length > 0 ? (
                            <div className="inventory-spell-selector">
                                <label htmlFor="inventory-spell-choice">Eligible spells</label>
                                <select
                                    id="inventory-spell-choice"
                                    value={inventorySpellChoice}
                                    onChange={event => setInventorySpellChoice(event.target.value)}
                                >
                                    <option value="">Select a spell</option>
                                    {inventorySpellOptions.map(spell => (
                                        <option
                                            key={`${spell.level}:${spell.name}`}
                                            value={`${spell.level}:${spell.name}`}
                                        >
                                            {spell.name} ({spell.level === 0 ? "Cantrip" : `Level ${spell.level}`})
                                            {spell.school ? ` - ${spell.school}` : ""}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        ) : (
                            <p className="inventory-spell-empty">
                                No eligible spells are available for this item from your Manage Spells options.
                            </p>
                        )}
                        <div className="inventory-spell-picker-actions">
                            <button
                                className="manage-spells-btn"
                                type="button"
                                onClick={saveInventorySpellChoice}
                                disabled={!inventorySpellChoice || inventorySpellOptions.length === 0}
                            >
                                Assign Spell
                            </button>
                            <button
                                className="inventory-spell-cancel-btn"
                                type="button"
                                onClick={() => {
                                    setInventorySpellItemIndex(null);
                                    setInventorySpellChoice("");
                                }}
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <RestOverlay
                show={showRestOverlay}
                preselectedRest={pendingRestType}
                character={character}
                currentHp={currentHp}
                maxHp={effectiveMaxHp}
                classRules={classRules}
                availableFeatures={availableFeatures}
                onClose={() => setShowRestOverlay(false)}
                onCompleteRest={handleCompleteRest}
            />

            <StatModifierOverlay
                config={statModConfig}
                onClose={() => setStatModConfig({ isOpen: false })}
                onApply={applyStatModifier}
                baseValue={statModConfig.type === 'ability'
                    ? (character.data.base_abilities?.[statModConfig.statKey] ?? 10)
                    : (character.data.hp_max_original || character.data.hp_max_base)}
                isApplying={isApplyingStatMod}
            />

            {
                showXpEditor && (
                    <div className="xp-editor-overlay" onClick={() => {
                        setIsFeatureListTransitioning(true);
                        setTimeout(() => {
                            setShowXpEditor(false);
                            setIsFeatureListTransitioning(false);
                            setIsFeatureListTransitioning(false);
                            setShowMulticlassSelection(false);
                            setSelectedLevelUpClass(null);
                            setPreviewChoices({});
                        }, 300);
                    }}>
                        <div className={`xp-editor-panel ${showMulticlassSelection ? 'is-preview-active' : ''}`} onClick={e => e.stopPropagation()}>
                            <div className="xp-editor-header">
                                <h3>✧ Experience Editor ✧</h3>
                                <button className="close-btn" onClick={() => {
                                    setIsFeatureListTransitioning(true);
                                    setTimeout(() => {
                                        setShowXpEditor(false);
                                        setShowMulticlassSelection(false);
                                        setShowMulticlassSelection(false);
                                        setSelectedLevelUpClass(null);
                                        setIsFeatureListTransitioning(false);
                                        setPreviewChoices({});
                                    }, 300);
                                }}>×</button>
                            </div>

                            <div className={`xp-editor-body ${showMulticlassSelection ? 'xp-editor-layout' : ''}`}>
                                {showMulticlassSelection && (
                                    <div className="preview-section multiclass-selection-panel">
                                        <div className="preview-features-container">
                                            <h3>
                                                Choose Your Next Class
                                            </h3>

                                            <div className="multiclass-class-grid">
                                                {[
                                                    "Barbarian",
                                                    "Bard",
                                                    "Cleric",
                                                    "Druid",
                                                    "Fighter",
                                                    "Monk",
                                                    "Paladin",
                                                    "Ranger",
                                                    "Rogue",
                                                    "Sorcerer",
                                                    "Warlock",
                                                    "Wizard"
                                                ].map(cls => (
                                                    <button
                                                        key={cls}
                                                        className={`multiclass-btn ${getMulticlassStatus(cls)}`}
                                                        onClick={() => {
                                                            const status = getMulticlassStatus(cls);

                                                            if (status === "blocked") {
                                                                const classData = multiclassRules?.[cls.toLowerCase()];

                                                                if (!classData) {
                                                                    addAlert(
                                                                        `Unable to check requirements for ${cls}.`,
                                                                        "warning"
                                                                    );
                                                                    return;
                                                                }

                                                                const requiredAbilities = Array.isArray(classData.primary_ability)
                                                                    ? classData.primary_ability
                                                                    : [classData.primary_ability];

                                                                const missing = requiredAbilities
                                                                    .filter(ability => {
                                                                        const score = character?.data?.abilities?.[ability.toLowerCase()] || 0;
                                                                        return score < 13;
                                                                    })
                                                                    .map(ability => `${ability} 13+`)
                                                                    .join(" or ");

                                                                addAlert(
                                                                    `You do not meet the requirements for ${cls}. Required: ${missing}`,
                                                                    "warning"
                                                                );

                                                                return;
                                                            }

                                                            setSelectedLevelUpClass(cls);

                                                            // Auto-set preview level to the level the character would actually gain
                                                            const existingClasses = character?.data?.class_levels || [];
                                                            const existingEntry = existingClasses.find(
                                                                c => c.class_name.toLowerCase() === cls.toLowerCase()
                                                            );
                                                            const nextLevelForClass = existingEntry
                                                                ? (existingEntry.level || 0) + 1
                                                                : 1;
                                                            handlePreviewLevelChange(nextLevelForClass);
                                                        }}
                                                    >
                                                        {cls}
                                                    </button>
                                                ))}
                                            </div>

                                            {selectedLevelUpClass && (
                                                <div className="preview-section">
                                                    <h4>Preview Level: {previewLevel}</h4>

                                                    <div className="level-selector">
                                                        {Array.from({ length: 20 }, (_, i) => i + 1).map(lvl => (
                                                            <button
                                                                key={lvl}
                                                                className={`level-btn ${previewLevel === lvl ? 'active' : ''}`}
                                                                onClick={() => handlePreviewLevelChange(lvl)}
                                                            >
                                                                {lvl}
                                                            </button>
                                                        ))}
                                                    </div>

                                                    <div className="preview-features-container">
                                                        {spellcastingRules && (
                                                            <button
                                                                className="preview-choice-btn preview-spell-launcher"
                                                                onClick={() => {
                                                                    setSpellOverlayPreviewMode(true);
                                                                    setPreviewSpells(character.data.spells || []);
                                                                    setShowSpellOverlay(true);
                                                                }}
                                                            >
                                                                📖 Manage Spells (Preview - Level {previewLevel})
                                                            </button>
                                                        )}
                                                        <div className={`preview-features-list ${isFeatureListTransitioning ? 'transitioning' : 'active'}`}>
                                                            {(() => {
                                                                const levelFeatures = [];
                                                                const previewClassRules = selectedLevelUpClass ? allClassRules[selectedLevelUpClass.toLowerCase()] : classRules;

                                                                // 1. Resolve Class features
                                                                if (previewClassRules?.features?.[previewLevel.toString()]) {
                                                                    levelFeatures.push(...previewClassRules.features[previewLevel.toString()].map(f => ({ ...f, source: previewClassRules.name })));
                                                                }

                                                                // 2. Resolve Subclass features (handling preview choices)
                                                                const previewSubclassKey = Object.keys(previewChoices).find(k => k.endsWith('_subclass'));
                                                                const previewSubclassChoice = previewSubclassKey ? previewChoices[previewSubclassKey] : null;
                                                                const previewSubclassId = previewSubclassChoice ? (typeof previewSubclassChoice === 'string' ? previewSubclassChoice : (previewSubclassChoice.id || previewSubclassChoice.name)) : null;

                                                                const effectiveSubclassId = previewSubclassId || character.class?.subclass;
                                                                const scInfo = previewClassRules?.subclasses?.[effectiveSubclassId];

                                                                if (effectiveSubclassId && scInfo?.features?.[previewLevel.toString()]) {
                                                                    levelFeatures.push(...scInfo.features[previewLevel.toString()].map(f => ({ ...f, source: scInfo.name })));
                                                                }

                                                                // 3. Resolve Chosen Feats (from previewChoices or saved featureChoices)
                                                                const combinedChoices = { ...(character.data?.featureChoices || {}), ...previewChoices };
                                                                Object.keys(combinedChoices).forEach(choiceId => {
                                                                    if (choiceId.includes('feat_or_asi') || choiceId.includes('epic_boon')) {
                                                                        const choices = combinedChoices[choiceId];
                                                                        const choiceArr = Array.isArray(choices) ? choices : (choices ? [choices] : []);

                                                                        const levelMatch = choiceId.match(/_(\d+)$/);
                                                                        const featLevel = levelMatch ? parseInt(levelMatch[1]) : 1;

                                                                        if (featLevel === previewLevel) {
                                                                            choiceArr.forEach(choiceName => {
                                                                                const skipStats = ['Feat', 'Strength', 'Dexterity', 'Constitution', 'Intelligence', 'Wisdom', 'Charisma'];
                                                                                if (skipStats.includes(choiceName)) return;

                                                                                const pools = [...(ruleOptions.origin || []), ...(ruleOptions.general || []), ...(ruleOptions.epic_boon || [])];
                                                                                const featData = pools.find(f => (f.name || f.id) === choiceName);

                                                                                if (featData) {
                                                                                    levelFeatures.push({
                                                                                        id: `chosen_feat_${choiceId}_${choiceName.replace(/\s+/g, '')}`,
                                                                                        name: `Feat: ${featData.name}`,
                                                                                        description: featData.description || (featData.effects ? featData.effects.join("\n\n") : ""),
                                                                                        source: 'Selected Feat (Preview)',
                                                                                        level: featLevel.toString(),
                                                                                        details: featData.details || {},
                                                                                        effects: featData.effects,
                                                                                        prerequisite: featData.prerequisite
                                                                                    });
                                                                                }
                                                                            });
                                                                        }
                                                                    }
                                                                });

                                                                if (levelFeatures.length === 0) {
                                                                    return <div className="no-features-msg">No new features at this level.</div>;
                                                                }

                                                                const ITEMS_PER_PAGE = 3;
                                                                const totalPages = Math.ceil(levelFeatures.length / ITEMS_PER_PAGE);
                                                                const startIndex = (previewPage - 1) * ITEMS_PER_PAGE;
                                                                const visibleFeatures = levelFeatures.slice(startIndex, startIndex + ITEMS_PER_PAGE);

                                                                return (
                                                                    <>
                                                                        {visibleFeatures.map(feature => {
                                                                            const options = resolveOptionsForFeature(
                                                                                feature,
                                                                                character,
                                                                                previewClassRules,
                                                                                allClassRules,
                                                                                ruleOptions,
                                                                                availableSpells,
                                                                                availableSpellsByClass
                                                                            );
                                                                            const choiceLimit = resolveFeatureChoiceLimit(feature, previewLevel);
                                                                            const hasChoices = options.length > 0 && choiceLimit > 0;
                                                                            const choice = previewChoices[feature.id];
                                                                            const isExpanded = previewExpandedFeatures[feature.id];

                                                                            return (
                                                                                <div key={feature.id} className={`preview-feature-card ${isExpanded ? 'expanded' : 'collapsed'}`}>
                                                                                    <div
                                                                                        className="preview-feature-header"
                                                                                        onClick={() => setPreviewExpandedFeatures(prev => ({ ...prev, [feature.id]: !prev[feature.id] }))}
                                                                                    >
                                                                                        <div className="preview-feature-header-left">
                                                                                            <span className="preview-feature-name">{feature.name}</span>
                                                                                            {(() => {
                                                                                                const currentChoices = Array.isArray(choice) ? choice : (choice ? [choice] : []);
                                                                                                const resolvedChoices = currentChoices.map(c => {
                                                                                                    const found = options.find(o => (typeof o === 'string' ? o : (o.id || o.name)) === c);
                                                                                                    return found ? (typeof found === 'string' ? { name: found } : found) : { name: c };
                                                                                                });
                                                                                                return resolvedChoices.map((rc, idx) => (
                                                                                                    <span key={idx} className="feature-choice-badge">{rc.name}</span>
                                                                                                ));
                                                                                            })()}
                                                                                        </div>
                                                                                        <div className="preview-feature-header-right">
                                                                                            {hasChoices && (
                                                                                                <button
                                                                                                    className="preview-choice-btn-compact"
                                                                                                    onClick={(e) => {
                                                                                                        e.stopPropagation();
                                                                                                        setChoiceOverlay({
                                                                                                            isOpen: true,
                                                                                                            feature,
                                                                                                            options,
                                                                                                            isPreview: true
                                                                                                        });
                                                                                                    }}
                                                                                                >
                                                                                                    {choice ? "Change" : "Choose"}
                                                                                                </button>
                                                                                            )}
                                                                                            <i className={`fa-solid fa-chevron-${isExpanded ? 'up' : 'down'}`}></i>
                                                                                        </div>
                                                                                    </div>
                                                                                    {isExpanded && (
                                                                                        <div className="preview-feature-desc-container">
                                                                                            <PreviewChoiceDetails
                                                                                                feature={feature}
                                                                                                choice={choice}
                                                                                                character={character}
                                                                                                level={previewLevel}
                                                                                                classRules={previewClassRules}
                                                                                                allClassRules={allClassRules}
                                                                                                ruleOptions={ruleOptions}
                                                                                            />
                                                                                            {/* Render chosen feat details for feat_or_asi features */}
                                                                                            {feature.id?.includes('feat_or_asi') && choice && (() => {
                                                                                                const currentChoices = Array.isArray(choice) ? choice : [choice];
                                                                                                const chosenFeats = currentChoices.map(c => {
                                                                                                    const found = options.find(o => (typeof o === 'string' ? o : (o.id || o.name)) === c);
                                                                                                    return found ? (typeof found === 'string' ? { name: found } : found) : { name: c };
                                                                                                });
                                                                                                return (
                                                                                                    <div className="chosen-options-list">
                                                                                                        {chosenFeats.map((opt, idx) => {
                                                                                                            const subChoiceId = `${feature.id}_sub_${idx}`;
                                                                                                            const rawSubChoice = previewChoices[subChoiceId];
                                                                                                            const currentSubChoices = Array.isArray(rawSubChoice) ? rawSubChoice : (rawSubChoice ? [rawSubChoice] : []);
                                                                                                            const hasSubChoices = !!opt.choice;

                                                                                                            return (
                                                                                                                <div key={idx} className="chosen-option-block">
                                                                                                                    <div className="chosen-option-header">
                                                                                                                        <h4>Selected: {opt.name}</h4>
                                                                                                                        {hasSubChoices && (
                                                                                                                            <button
                                                                                                                                className="feature-choice-btn sub-choice-btn"
                                                                                                                                onClick={(e) => {
                                                                                                                                    e.stopPropagation();
                                                                                                                                    const virtualFeature = {
                                                                                                                                        ...feature,
                                                                                                                                        id: subChoiceId,
                                                                                                                                        name: `${opt.name} Choice`,
                                                                                                                                        details: { choice: opt.choice }
                                                                                                                                    };
                                                                                                                                    setChoiceOverlay({
                                                                                                                                        isOpen: true,
                                                                                                                                        feature: virtualFeature,
                                                                                                                                        options: opt.choice.options,
                                                                                                                                        isPreview: true
                                                                                                                                    });
                                                                                                                                }}
                                                                                                                            >
                                                                                                                                {currentSubChoices.length > 0 ? 'Change' : 'Choose'}
                                                                                                                            </button>
                                                                                                                        )}
                                                                                                                    </div>
                                                                                                                    {currentSubChoices.length > 0 && (
                                                                                                                        <div className="sub-choice-badges">
                                                                                                                            {currentSubChoices.map((c, i) => (
                                                                                                                                <span key={i} className="feature-choice-badge sub-badge">{c}</span>
                                                                                                                            ))}
                                                                                                                        </div>
                                                                                                                    )}
                                                                                                                </div>
                                                                                                            );
                                                                                                        })}
                                                                                                    </div>
                                                                                                );
                                                                                            })()}
                                                                                            <div className="preview-feature-desc">
                                                                                                {feature.prerequisite && (() => {
                                                                                                    const warning = checkFeatPrerequisites(
                                                                                                        feature.prerequisite,
                                                                                                        character,
                                                                                                        previewLevel,
                                                                                                        previewClassRules,
                                                                                                        allClassRules,
                                                                                                        ruleOptions
                                                                                                    );
                                                                                                    return (
                                                                                                        <div className={`feat-prerequisite-line ${warning ? 'unmet' : 'met'}`}>
                                                                                                            <span className="prereq-icon">{warning ? '⚠' : '✓'}</span>
                                                                                                            <span className="prereq-text">
                                                                                                                Prerequisite: {Array.isArray(feature.prerequisite) ? feature.prerequisite.flat().join(', ') : feature.prerequisite}
                                                                                                            </span>
                                                                                                            {warning && (
                                                                                                                <span className="prereq-warning-inline"> — Not met: {warning}</span>
                                                                                                            )}
                                                                                                        </div>
                                                                                                    );
                                                                                                })()}

                                                                                                {feature.effects && Array.isArray(feature.effects) && (
                                                                                                    <div className="feat-effects-list">
                                                                                                        {feature.effects.map((eff, i) => (
                                                                                                            <p key={i} className="feat-effect-item">{processRichText(eff)}</p>
                                                                                                        ))}
                                                                                                    </div>
                                                                                                )}
                                                                                                {feature.description}
                                                                                            </div>
                                                                                        </div>
                                                                                    )}
                                                                                </div>
                                                                            );
                                                                        })}

                                                                        {totalPages > 1 && (
                                                                            <div className="preview-pagination">
                                                                                {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                                                                                    <button
                                                                                        key={p}
                                                                                        className={`page-dot ${previewPage === p ? 'active' : ''}`}
                                                                                        onClick={() => handlePreviewPageChange(p)}
                                                                                    />
                                                                                ))}
                                                                            </div>
                                                                        )}
                                                                    </>
                                                                );
                                                            })()}
                                                        </div>

                                                        <div className="selected-class-info" style={{ marginTop: '20px', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '15px' }}>
                                                            <span style={{ fontSize: '1.2em', color: '#ffb347' }}>
                                                                Selected: {selectedLevelUpClass} (Level {previewLevel})
                                                            </span>

                                                            <button
                                                                className="action-btn levelup-btn"
                                                                onClick={handleLevelUp}
                                                                disabled={xp < (XP_THRESHOLDS[character.level + 1] || 0) || character.level >= 20}
                                                            >
                                                                ✧ Confirm Level Up ✧
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}

                                <div className={showMulticlassSelection ? 'xp-editor-main' : ''}>
                                    <div className="xp-status">
                                        <span>Current Level: <strong>{character.level}</strong></span>
                                        <span>Current XP: <strong>{xp}</strong></span>
                                    </div>

                                    <div className="xp-controls">
                                        <label>Adjust Experience</label>
                                        <div className="xp-adjust-row">
                                            <button onClick={() => handleXpAdjust(-10)}>-10</button>
                                            <button onClick={() => handleXpAdjust(-1)}>-1</button>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                pattern="[0-9]*"
                                                value={tempXp}
                                                onChange={(e) => {
                                                    let rawVal = e.target.value.replace(/\D/g, "");
                                                    if (rawVal.length > 7) rawVal = rawVal.slice(0, 7);
                                                    // Handle multiple zeros or leading zeros during typing
                                                    if (rawVal.length > 1 && rawVal.startsWith("0")) {
                                                        rawVal = rawVal.replace(/^0+/, "") || "0";
                                                    }
                                                    setTempXp(rawVal);
                                                }}
                                                onBlur={handleXpBlur}
                                            />
                                            <button onClick={() => handleXpAdjust(1)}>+1</button>
                                            <button onClick={() => handleXpAdjust(10)}>+10</button>
                                        </div>
                                        <div className="xp-threshold-hint">
                                            Next Level: {XP_THRESHOLDS[character.level + 1] || "None"} XP
                                        </div>
                                    </div>

                                    <div className="xp-actions">
                                        {(isOwner || isAdmin) && (
                                            <button
                                                className="action-btn levelup-btn"
                                                onClick={() => {
                                                    if (showMulticlassSelection) {
                                                        setShowMulticlassSelection(false);
                                                        setSelectedLevelUpClass(null);
                                                    } else {
                                                        openLevelUpSelection();
                                                    }
                                                }}
                                            >
                                                {showMulticlassSelection ? "Cancel Level Up" : "✧ Level Up ✧"}
                                            </button>
                                        )}
                                        {(isOwner || isAdmin) && (
                                            <button
                                                className="action-btn leveldown-btn"
                                                onClick={handleLevelDown}
                                                disabled={character.level <= 1 || xp !== (XP_THRESHOLDS[character.level] || 0)}
                                                title={xp !== (XP_THRESHOLDS[character.level] || 0) ? `Reset XP to ${XP_THRESHOLDS[character.level]} to Level Down` : ""}
                                            >
                                                ⚠ Level Down
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }

            <FeatureChoiceOverlay
                isOpen={choiceOverlay.isOpen}
                feature={choiceOverlay.feature}
                options={choiceOverlay.options || []}
                onSelect={(fid, c) => handleFeatureChoice(
                    fid,
                    c,
                    choiceOverlay.feature,
                    choiceOverlay.isPreview,
                    choiceOverlay.isRestChoiceChange
                )}
                currentChoice={choiceOverlay.feature ? (choiceOverlay.isPreview ? previewChoices[choiceOverlay.feature.id] : featureChoices[choiceOverlay.feature.id]) : null}
                onClose={() => setChoiceOverlay({ isOpen: false, feature: null })}
                level={choiceOverlay.isPreview ? previewLevel : character.level}
                character={character}
                classRules={
                    choiceOverlay.isPreview && selectedLevelUpClass
                        ? allClassRules[selectedLevelUpClass.toLowerCase()]
                        : classRules
                }
                allClassRules={allClassRules}
                ruleOptions={ruleOptions}
                replaceSingleChoice={choiceOverlay.replaceSingleChoice}
                appendOnlyChoices={choiceOverlay.appendOnlyChoices}
            />

            {
                showGoldActionModal && (
                    <div className="modal-overlay gold-transfer-overlay" onClick={() => setShowGoldActionModal(false)}>
                        <div className="transfer-modal card premium-theme gold-modal gold-action-modal" onClick={event => event.stopPropagation()}>
                            <div className="modal-header">
                                <h3><i className="fa-solid fa-coins"></i> Manage Gold</h3>
                                <button className="close-btn" onClick={() => setShowGoldActionModal(false)}>✕</button>
                            </div>
                            <p className="gold-action-balance">Current Balance: <strong>{gold} GP</strong></p>
                            <div className="gold-action-buttons">
                                {isHostedRunGoldManager && (
                                    <button
                                        type="button"
                                        className="confirm-transfer-btn"
                                        onClick={() => {
                                            setShowGoldActionModal(false);
                                            setGoldAdditionAmount(1);
                                            setShowAddGoldModal(true);
                                        }}
                                    >
                                        <i className="fa-solid fa-plus"></i> Add Gold
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="confirm-transfer-btn"
                                    onClick={() => {
                                        setShowGoldActionModal(false);
                                        setGoldRemovalAmount(1);
                                        setShowRemoveGoldModal(true);
                                    }}
                                >
                                    <i className="fa-solid fa-minus"></i> Remove Gold
                                </button>
                                <button
                                    type="button"
                                    className="confirm-transfer-btn"
                                    onClick={() => {
                                        setShowGoldActionModal(false);
                                        setGoldTransferAmount(1);
                                        setGoldTransferRecipient(null);
                                        setShowGoldTransferModal(true);
                                    }}
                                >
                                    <i className="fa-solid fa-money-bill-transfer"></i> Transfer Gold
                                </button>
                            </div>
                        </div>
                    </div>
                )
            }

            {
                showRemoveGoldModal && (
                    <div className="modal-overlay gold-transfer-overlay" onClick={() => !isRemovingGold && setShowRemoveGoldModal(false)}>
                        <div className="transfer-modal card premium-theme gold-modal" onClick={event => event.stopPropagation()}>
                            <div className="modal-header">
                                <h3><i className="fa-solid fa-coins"></i> Remove Gold</h3>
                                <button className="close-btn" onClick={() => setShowRemoveGoldModal(false)} disabled={isRemovingGold}>✕</button>
                            </div>
                            <div className="gold-transfer-content">
                                <div className="gold-stats">
                                    <div className="stat-item">
                                        <span className="label">Current Balance:</span>
                                        <span className="value">{gold} GP</span>
                                    </div>
                                    <div className="stat-item highlight">
                                        <span className="label">Balance After Removal:</span>
                                        <span className="value">{gold - (parseInt(goldRemovalAmount, 10) || 0)} GP</span>
                                    </div>
                                </div>

                                <div className="amount-input-group">
                                    <label htmlFor="gold-removal-amount">Amount to Remove:</label>
                                    <div className="input-with-unit">
                                        <input
                                            id="gold-removal-amount"
                                            type="number"
                                            min="1"
                                            max={gold}
                                            step="1"
                                            value={goldRemovalAmount}
                                            onChange={event => {
                                                const amount = parseInt(event.target.value, 10);
                                                setGoldRemovalAmount(
                                                    Number.isNaN(amount)
                                                        ? 1
                                                        : Math.max(1, Math.min(gold || 1, amount))
                                                );
                                            }}
                                        />
                                        <span>GP</span>
                                    </div>
                                </div>

                                <div className="gold-modal-actions">
                                    <button
                                        type="button"
                                        className="confirm-transfer-btn"
                                        disabled={isRemovingGold || gold <= 0 || goldRemovalAmount <= 0 || goldRemovalAmount > gold}
                                        onClick={removeGold}
                                    >
                                        <i className="fa-solid fa-minus"></i> {isRemovingGold ? "Removing..." : "Remove Gold"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }

            {
                showAddGoldModal && (
                    <div className="modal-overlay gold-transfer-overlay" onClick={() => !isAddingGold && setShowAddGoldModal(false)}>
                        <div className="transfer-modal card premium-theme gold-modal" onClick={event => event.stopPropagation()}>
                            <div className="modal-header">
                                <h3><i className="fa-solid fa-coins"></i> Add Gold</h3>
                                <button className="close-btn" onClick={() => setShowAddGoldModal(false)} disabled={isAddingGold}>✕</button>
                            </div>
                            <div className="gold-transfer-content">
                                <div className="gold-stats">
                                    <div className="stat-item">
                                        <span className="label">Current Balance:</span>
                                        <span className="value">{gold} GP</span>
                                    </div>
                                    <div className="stat-item highlight">
                                        <span className="label">Balance After Addition:</span>
                                        <span className="value">{gold + (parseInt(goldAdditionAmount, 10) || 0)} GP</span>
                                    </div>
                                </div>

                                <div className="amount-input-group">
                                    <label htmlFor="gold-addition-amount">Amount to Add:</label>
                                    <div className="input-with-unit">
                                        <input
                                            id="gold-addition-amount"
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={goldAdditionAmount}
                                            onChange={event => {
                                                const amount = parseInt(event.target.value, 10);
                                                setGoldAdditionAmount(Number.isNaN(amount) ? 1 : Math.max(1, amount));
                                            }}
                                        />
                                        <span>GP</span>
                                    </div>
                                </div>

                                <div className="gold-modal-actions">
                                    <button
                                        type="button"
                                        className="confirm-transfer-btn"
                                        disabled={isAddingGold || goldAdditionAmount <= 0}
                                        onClick={addGold}
                                    >
                                        <i className="fa-solid fa-plus"></i> {isAddingGold ? "Adding..." : "Add Gold"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }

            {
                showGoldTransferModal && (
                    <div className="modal-overlay gold-transfer-overlay" onClick={() => setShowGoldTransferModal(false)}>
                        <div className="transfer-modal card premium-theme gold-modal" onClick={e => e.stopPropagation()}>
                            <div className="modal-header">
                                <h3><i className="fa-solid fa-money-bill-transfer"></i> Transfer Gold</h3>
                                <button className="close-btn" onClick={() => setShowGoldTransferModal(false)}>✕</button>
                            </div>
                            <div className="gold-transfer-content">
                                <div className="gold-stats">
                                    <div className="stat-item">
                                        <span className="label">Current Balance:</span>
                                        <span className="value">{gold} GP</span>
                                    </div>
                                    <div className="stat-item highlight">
                                        <span className="label">New Balance:</span>
                                        <span className="value">{gold - (parseInt(goldTransferAmount) || 0)} GP</span>
                                    </div>
                                </div>

                                <div className="amount-input-group">
                                    <label>Amount to Send:</label>
                                    <div className="input-with-unit">
                                        <input
                                            type="number"
                                            min="1"
                                            max={gold}
                                            value={goldTransferAmount}
                                            onChange={(e) => setGoldTransferAmount(Math.max(1, Math.min(gold, parseInt(e.target.value) || 0)))}
                                        />
                                        <span>GP</span>
                                    </div>
                                </div>

                                <div className="transfer-target-list">
                                    <p className="notice">Select a recipient:</p>
                                    <div
                                        className={`recipient-option ${goldTransferRecipient === 'vault' ? 'selected' : ''}`}
                                        onClick={() => setGoldTransferRecipient('vault')}
                                    >
                                        <div className="recipient-info">
                                            <span className="char-name"><i className="fa-solid fa-box-open"></i> Party Vault</span>
                                            <span className="owner-name">Available for party members to claim</span>
                                        </div>
                                        {goldTransferRecipient === 'vault' && <i className="fa-solid fa-circle-check"></i>}
                                    </div>
                                    {sessionParticipants.map(participant => (
                                        <div
                                            key={participant.character.id}
                                            className={`recipient-option ${goldTransferRecipient === participant.character.id ? 'selected' : ''}`}
                                            onClick={() => setGoldTransferRecipient(participant.character.id)}
                                        >
                                            <div className="recipient-info">
                                                <span className="char-name">{participant.character.name}</span>
                                                <span className="owner-name">Owner: {participant.username}</span>
                                            </div>
                                            {goldTransferRecipient === participant.character.id && <i className="fa-solid fa-circle-check"></i>}
                                        </div>
                                    ))}
                                </div>

                                <button
                                    className="confirm-transfer-btn"
                                    disabled={!goldTransferRecipient || goldTransferAmount <= 0 || goldTransferAmount > gold}
                                    onClick={() => transferGold(goldTransferRecipient)}
                                >
                                    <i className="fa-solid fa-paper-plane"></i> Confirm Gold Transfer
                                </button>
                            </div>
                        </div>
                    </div>
                )
            }

            {
                (isGiftsLoading || revealedGifts.gold.length > 0 || revealedGifts.items.length > 0) && (
                    <div className="gifts-notice-container">
                        {isGiftsLoading && (
                            <div className="gift-loading-notice">
                                <i className="fa-solid fa-spinner fa-spin"></i>
                                <span>Processing incoming gifts...</span>
                            </div>
                        )}

                        {character?.data?.gold_gifts?.filter(g => revealedGifts.gold.includes(g.id || `${g.amount}-${g.from_character_name}`)).map((gift, idx) => (
                            <div key={`gold-${idx}`} className="gold-gift-notice">
                                <div className="gift-text">
                                    <i className="fa-solid fa-coins"></i>
                                    <span>You received <strong>{gift.amount} GP</strong> from <strong>{gift.from_character_name}</strong>!</span>
                                </div>
                                <button className="gold-accept-btn" onClick={handleAcknowledgeGold}>Accept</button>
                            </div>
                        ))}

                        {inventoryItems.filter(item => item.is_new_gift && revealedGifts.items.includes(item.originalIndex)).map((item, idx) => (
                            <div key={`item-${idx}`} className="item-gift-notice">
                                <div className="gift-text">
                                    <i className="fa-solid fa-gift"></i>
                                    <span>Received <strong>{item.name}</strong> from <strong>{item.from_character_name}</strong>!</span>
                                </div>
                                <button className="item-accept-btn" onClick={() => handleAcceptItemWithScroll(item.originalIndex)}>Accept</button>
                            </div>
                        ))}
                    </div>
                )
            }
            <BackToTop />
        </div >
    );
}

export default CharacterSheet;