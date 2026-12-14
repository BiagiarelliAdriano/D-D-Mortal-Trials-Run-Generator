export const resolveScalingValue = (scalingData, level) => {
    if (typeof scalingData !== "object" || scalingData === null) return scalingData;

    let bestValue = null;
    let highestLevelFound = -1;

    for (const [range, value] of Object.entries(scalingData)) {
        const parts = range.split("-");
        if (parts.length === 2) {
            const min = Number.parseInt(parts[0], 10);
            const max = Number.parseInt(parts[1], 10);
            if (level >= min && level <= max) return value;
        } else if (range.endsWith("+")) {
            const min = Number.parseInt(range, 10);
            if (level >= min && min > highestLevelFound) {
                highestLevelFound = min;
                bestValue = value;
            }
        } else {
            const milestone = Number.parseInt(range, 10);
            if (!Number.isNaN(milestone) && level >= milestone && milestone > highestLevelFound) {
                highestLevelFound = milestone;
                bestValue = value;
            }
        }
    }

    return bestValue;
};

const getFeatureLevel = (feature, fallbackLevel) =>
    feature?.currentClassLevel ?? fallbackLevel;

const getFeatureRuleId = feature => feature?.ruleId || feature?.id;

const requiredFeaturesAreActive = (features, effect, activeFeatureIds) =>
    asList(effect.requiresActiveFeatures).every(requiredFeatureId =>
        (features || []).some(candidate =>
            getFeatureRuleId(candidate) === requiredFeatureId &&
            activeFeatureIds.includes(candidate.id)
        )
    );

const requiredFeatureChoiceIsSelected = (features, effect, featureChoices) => {
    const requirement = effect.requiresFeatureChoice;
    if (!requirement) return true;

    const sourceFeature = (features || []).find(candidate =>
        getFeatureRuleId(candidate) === requirement.featureId ||
        candidate.id === requirement.featureId
    );
    const selectedChoice = featureChoices?.[sourceFeature?.id || requirement.featureId];
    return Array.isArray(selectedChoice)
        ? selectedChoice.includes(requirement.value)
        : selectedChoice === requirement.value;
};

export const resolveFeatureActivation = (feature, fallbackLevel = 1) => {
    const activation = feature?.automation?.activation;
    const level = getFeatureLevel(feature, fallbackLevel);
    const usesDetail = activation?.usesDetail ??
        (feature?.details?.uses !== undefined ? "uses" : null);
    const resolvedMaxUses = usesDetail
        ? resolveScalingValue(feature.details?.[usesDetail], level)
        : null;

    return {
        mode: activation?.mode ?? null,
        action: activation?.action ?? null,
        ui: activation?.ui ?? null,
        activeMessage: activation?.activeMessage ?? null,
        maxUses: resolvedMaxUses ??
            (feature?.ruleId === "berserker_intimidating_presence" ? 1 : null)
    };
};

export const resolveFeatureChoiceLimit = (feature, level = 1) => {
    if (!feature?.details) return 1;
    const details = feature.details;

    if (details.choice?.choose) return details.choice.choose;

    const scaling = details.weapons_mastered?.scaling || details.Scaling;
    if (scaling) {
        const value = resolveScalingValue(scaling, getFeatureLevel(feature, level));
        if (typeof value === "number") return value;
        if (typeof value === "string") {
            const match = value.match(/(\d+)/);
            if (match) return Number.parseInt(match[1], 10);
        }
    }

    if (typeof details.masteries === "number") return details.masteries;
    if (typeof details.number_to_choose === "number") return details.number_to_choose;
    return 1;
};

const effectIsActive = (feature, effect, activeFeatureIds) =>
    !effect.activeOnly || activeFeatureIds.includes(feature.id);

const resolveEffectDetail = (feature, effect, field) => {
    const detailKey = effect[`${field}Detail`];
    if (!detailKey) return effect[field];

    const directValue = feature.details?.[detailKey];
    return directValue !== undefined
        ? directValue
        : String(detailKey).split(".").reduce(
            (value, key) => value?.[key],
            feature.details
        );
};

const asList = value => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") {
        return value.split(",").map(entry => entry.trim()).filter(Boolean);
    }
    return [];
};

const matchesCondition = (condition, context) =>
    !condition || Object.entries(condition).every(([key, value]) => {
        const actual = context[key];
        if (Array.isArray(value)) {
            return value.some(option => String(option).toLowerCase() === String(actual).toLowerCase());
        }
        return String(value).toLowerCase() === String(actual).toLowerCase();
    });

export const resolveFeatureAdvantageSources = (
    features,
    activeFeatureIds = [],
    rollType,
    ability
) => (features || []).flatMap(feature =>
    (feature.automation?.effects || [])
        .filter(effect =>
            effect.type === "advantage" &&
            effectIsActive(feature, effect, activeFeatureIds) &&
            asList(effect.rollTypes).includes(rollType) &&
            (
                !ability ||
                asList(effect.abilities).some(
                    effectAbility => String(effectAbility).toLowerCase() === String(ability).toLowerCase()
                )
            )
        )
        .map(effect => ({
            featureName: feature.name,
            note: effect.note || null
        }))
);

export const featureGrantsAdvantage = (
    features,
    activeFeatureIds = [],
    rollType,
    ability
) => resolveFeatureAdvantageSources(
    features,
    activeFeatureIds,
    rollType,
    ability
).length > 0;

export const resolveFeatureAbilityScoreTags = (features, ability, score) =>
    (features || []).flatMap(feature =>
        (feature.automation?.effects || [])
            .filter(effect =>
                effect.type === "ability_score_tag" &&
                asList(effect.abilities).some(
                    effectAbility => String(effectAbility).toLowerCase() === String(ability).toLowerCase()
                )
            )
            .map(effect => ({
                label: effect.label,
                tooltip: String(effect.tooltip || "").replace(/\{abilityScore\}/g, String(score))
            }))
            .filter(tag => tag.label && tag.tooltip)
    );

export const resolveFeatureAbilityScores = (features, baseScores = {}) => {
    const scores = { ...baseScores };

    (features || []).forEach(feature => {
        const scoreEffects = (feature.automation?.effects || [])
            .filter(effect => effect.type === "ability_score_bonus");
        // Preserve the bonus when an already-running API serves older rule data.
        const effects = scoreEffects.length > 0
            ? scoreEffects
            : feature.ruleId === "barbarian_primal_champion"
                ? [{
                    abilities: ["strength", "constitution"],
                    value: 4,
                    maximum: 25
                }]
                : [];

        effects.forEach(effect => {
            const bonus = Number(effect.value);
            if (!Number.isFinite(bonus)) return;

            asList(effect.abilities).forEach(ability => {
                const currentScore = Number(scores[ability] ?? 10);
                if (!Number.isFinite(currentScore)) return;

                const increasedScore = currentScore + bonus;
                const maximum = Number(effect.maximum);
                scores[ability] = Number.isFinite(maximum)
                    ? Math.min(increasedScore, maximum)
                    : increasedScore;
            });
        });
    });

    return scores;
};

export const resolveFeatureGrantedSpells = features =>
    (features || []).flatMap(feature => {
        const effects = (feature.automation?.effects || [])
            .filter(effect => effect.type === "spell_grant");
        const grants = effects.length > 0
            ? effects.map(effect => ({
                spells: effect.spells,
                ability: effect.ability,
                ritualOnly: effect.ritualOnly
            }))
            : Array.isArray(feature.details?.spells) && feature.details?.ability
                ? [{
                    spells: feature.details.spells,
                    ability: String(feature.details.ability).toLowerCase(),
                    ritualOnly: /ritual/i.test(feature.details.casting_mode || "")
                }]
                : [];

        return grants.flatMap(grant => asList(grant.spells).map(spellName => ({
            name: spellName,
            className: feature.classId || null,
            ability: grant.ability || null,
            ritualOnly: Boolean(grant.ritualOnly),
            featureId: feature.ruleId || feature.id
        })));
    });

const normalizeSkillKey = skill =>
    String(typeof skill === "object" ? (skill.id || skill.name || "") : skill)
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "_");

export const resolveFeatureSkillProficiencyOptions = (
    feature,
    classRules,
    allClassRules,
    characterData
) => {
    const choice = feature?.details?.choice;
    if (
        choice?.type !== "skill_proficiency" ||
        choice.optionsSource !== "class_skills"
    ) {
        return null;
    }

    const ownerRules = allClassRules?.[feature.classId] || classRules;
    const skillOptions = ownerRules?.proficiencies?.skills?.options || [];
    const existingProficiencies = new Set(
        Object.entries(characterData?.data?.skillProficiencies || {})
            .filter(([, isProficient]) => isProficient)
            .map(([skillKey]) => normalizeSkillKey(skillKey))
    );

    return skillOptions.filter(skill =>
        !existingProficiencies.has(normalizeSkillKey(skill))
    );
};

export const resolveFeatureSkillProficiencies = (features, featureChoices = {}) => {
    const skillKeys = new Set();

    (features || []).forEach(feature => {
        (feature.automation?.effects || [])
            .filter(effect => effect.type === "skill_proficiency")
            .forEach(effect => {
                const value = effect.valueFrom === "feature_choice"
                    ? featureChoices[feature.id]
                    : effect.value;
                const values = Array.isArray(value) ? value : [value];
                values.forEach(skill => {
                    if (skill) skillKeys.add(normalizeSkillKey(skill));
                });
            });
    });

    return [...skillKeys];
};

export const resolveFeatureExtraAttackCount = features => {
    const attackCounts = (features || []).flatMap(feature =>
        (feature.automation?.effects || [])
            .filter(effect => effect.type === "extra_attack")
            .map(effect => Number(effect.attacks))
            .filter(attacks => Number.isInteger(attacks) && attacks > 1)
    );

    return attackCounts.length > 0 ? Math.max(...attackCounts) : null;
};

export const resolveFeatureSpeed = (
    baseSpeed,
    features,
    inventoryItems,
    armorRules
) => {
    const speedBonus = (features || [])
        .flatMap(feature => feature.automation?.effects || [])
        .filter(effect => effect.type === "speed_bonus")
        .filter(effect => {
            const requiredArmorType = effect.requiresNotWearingArmorType;
            if (!requiredArmorType) return true;

            return !(inventoryItems || []).some(item =>
                item?.equipped &&
                getArmorRules(item, armorRules)?.type === requiredArmorType
            );
        })
        .reduce((total, effect) => total + (Number(effect.value) || 0), 0);

    if (!speedBonus) return baseSpeed;
    if (typeof baseSpeed === "number") return baseSpeed + speedBonus;

    const speedText = String(baseSpeed ?? "");
    const match = speedText.match(/-?\d+(?:\.\d+)?/);
    if (!match) return baseSpeed;

    const adjustedSpeed = Number(match[0]) + speedBonus;
    return speedText.replace(match[0], String(adjustedSpeed));
};

const getFeatureEffectRange = (value, level) => {
    const resolved = resolveScalingValue(value, level);
    if (typeof resolved === "number") return resolved;
    const match = String(resolved ?? "").match(/(\d+(?:\.\d+)?)\s*(?:ft\b|feet\b)/i);
    return match ? Number(match[1]) : 0;
};

const getFeatureText = value => {
    if (typeof value === "string" || typeof value === "number") return String(value);
    if (Array.isArray(value)) return value.map(getFeatureText).join(" ");
    if (value && typeof value === "object") {
        return Object.values(value).map(getFeatureText).join(" ");
    }
    return "";
};

const parseDarkvisionValue = value => {
    const text = getFeatureText(value);
    const rangeMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:ft\b|feet\b)/i);
    const increaseMatch = text.match(
        /(?:\+\s*|(?:range\s+)?increas(?:e|es|ed)\s+by\s*)(\d+(?:\.\d+)?)\s*(?:ft\b|feet\b)/i
    );

    return {
        range: rangeMatch ? Number(rangeMatch[1]) : 0,
        increase: increaseMatch ? Number(increaseMatch[1]) : 0
    };
};

export const resolveFeatureDarkvision = (
    features,
    featureChoices = {},
    activeFeatureIds = [],
    speciesVariant = null
) => {
    let range = 0;
    const increases = [];

    (features || []).forEach(feature => {
        const effects = feature.automation?.effects || [];
        let hasConfiguredDarkvision = false;

        effects
            .filter(effect => effect.type === "darkvision")
            .forEach(effect => {
                hasConfiguredDarkvision = true;
                if (!effectIsActive(feature, effect, activeFeatureIds)) return;
                if (!requiredFeaturesAreActive(features, effect, activeFeatureIds)) return;
                if (!requiredFeatureChoiceIsSelected(features, effect, featureChoices)) return;

                const effectRange = getFeatureEffectRange(
                    effect.range ?? effect.value,
                    getFeatureLevel(feature, 1)
                );
                if (effectRange <= 0) return;

                if (effect.mode === "grant_or_increase" || effect.mode === "increase") {
                    increases.push(effectRange);
                } else {
                    range = Math.max(range, effectRange);
                }
            });

        if (hasConfiguredDarkvision) return;

        const isDarkvisionFeature = feature.name?.trim().toLowerCase() === "darkvision";
        const detail = feature.details?.darkvision;
        const variantOptions = feature.source === "Species" && speciesVariant
            ? feature.details?.Options || feature.details?.options
            : null;
        const selectedVariantOption = Array.isArray(variantOptions)
            ? variantOptions.find(option =>
                String(option?.name || "").toLowerCase() === String(speciesVariant).toLowerCase()
            )
            : null;
        const selectedVariantText = getFeatureText(selectedVariantOption);
        const hasVariantDarkvision = /darkvision/i.test(selectedVariantText);
        if (!isDarkvisionFeature && detail === undefined && !hasVariantDarkvision) return;

        const parsed = parseDarkvisionValue(
            detail !== undefined
                ? detail
                : `${feature.summary || ""} ${feature.description || ""}`
        );
        if (parsed.increase > 0) {
            increases.push(parsed.increase);
        } else {
            range = Math.max(range, parsed.range);
        }

        if (hasVariantDarkvision) {
            const variantVision = parseDarkvisionValue(selectedVariantText);
            range = Math.max(range, variantVision.range);
            if (variantVision.increase > 0) increases.push(variantVision.increase);
        }
    });

    increases.forEach(increase => {
        range = range > 0 ? range + increase : increase;
    });

    return range > 0 ? range : null;
};

export const resolveFeatureMovementSpeeds = (
    features,
    walkingSpeed,
    activeFeatureIds = [],
    featureChoices = {}
) => {
    const movementSpeeds = {};
    const hoveringSpeeds = {};

    (features || []).forEach(feature => {
        (feature.automation?.effects || [])
            .filter(effect => effect.type === "movement_speed")
            .forEach(effect => {
                if (!effectIsActive(feature, effect, activeFeatureIds)) return;
                if (!requiredFeaturesAreActive(features, effect, activeFeatureIds)) return;
                if (!requiredFeatureChoiceIsSelected(features, effect, featureChoices)) return;

                const movementType = String(effect.movementType || "").toLowerCase();
                if (!movementType) return;

                const speed = effect.mode === "equal_to_walking_speed"
                    ? walkingSpeed
                    : resolveScalingValue(
                        effect.speed ?? effect.value,
                        getFeatureLevel(feature, 1)
                    );
                if (speed !== null && speed !== undefined && speed !== "") {
                    movementSpeeds[movementType] = speed;
                    if (effect.canHover) hoveringSpeeds[movementType] = true;
                }
            });
    });

    if (Object.keys(hoveringSpeeds).length > 0) {
        movementSpeeds.hovering = hoveringSpeeds;
    }

    return movementSpeeds;
};

export const resolveFeatureDamageBonuses = (
    features,
    activeFeatureIds = [],
    context,
    fallbackLevel = 1
) => {
    const allFeatures = features || [];
    return allFeatures.flatMap(feature =>
        (feature.automation?.effects || [])
            .filter(effect =>
                effect.type === "damage_bonus" &&
                effectIsActive(feature, effect, activeFeatureIds) &&
                requiredFeaturesAreActive(allFeatures, effect, activeFeatureIds) &&
                matchesCondition(effect.condition, context)
            )
            .map(effect => {
                const value = resolveEffectDetail(feature, effect, "value");
                const level = getFeatureLevel(feature, fallbackLevel);
                const amount = typeof value === "object"
                    ? resolveScalingValue(value, level)
                    : value;
                const diceUpgradeConfig = effect.diceUpgrade || (
                    feature.ruleId === "barbarian_brutal_strike"
                        ? {
                            featureId: "barbarian_brutal_strike_upgrade",
                            detail: "damage"
                        }
                        : null
                );
                const diceUpgrade = diceUpgradeConfig
                    ? allFeatures.find(candidate =>
                        getFeatureRuleId(candidate) === diceUpgradeConfig.featureId
                    )?.details?.[diceUpgradeConfig.detail]
                    : null;
                let dice = typeof diceUpgrade === "string"
                    ? diceUpgrade
                    : resolveEffectDetail(feature, effect, "dice");

                if (!dice && effect.diceCountFromDetail) {
                    const { featureId, detail, die } = effect.diceCountFromDetail;
                    const sourceFeature = allFeatures.find(candidate =>
                        getFeatureRuleId(candidate) === featureId
                    );
                    const sourceValue = sourceFeature?.details?.[detail];
                    const countValue = typeof sourceValue === "object"
                        ? resolveScalingValue(
                            sourceValue,
                            getFeatureLevel(sourceFeature, fallbackLevel)
                        )
                        : sourceValue;
                    const count = Number.parseInt(String(countValue), 10);
                    if (Number.isInteger(count) && count > 0 && typeof die === "string") {
                        dice = `${count}${die}`;
                    }
                }

                return {
                    amount: Number(amount) || 0,
                    ...(typeof dice === "string" ? { dice } : {}),
                    separateDamage: Boolean(effect.separateDamage),
                    label: effect.label || `${feature.name} Damage`
                };
            })
            .filter(bonus => bonus.amount !== 0 || bonus.dice)
    );
};

export const resolveFeatureDefenses = (features, activeFeatureIds = [], featureChoices = {}) => {
    const result = { resistances: [], immunities: [] };
    const resistanceDisplayOrders = [];

    (features || []).forEach(feature => {
        const effects = feature.automation?.effects || [];
        const configuredResistance = effects.some(effect => effect.type === "resistance");
        const configuredImmunity = effects.some(effect => effect.type === "immunity");

        effects.forEach(effect => {
            if (!effectIsActive(feature, effect, activeFeatureIds)) return;
            if (!requiredFeaturesAreActive(features, effect, activeFeatureIds)) return;
            if (!requiredFeatureChoiceIsSelected(features, effect, featureChoices)) return;
            const effectTypes = effect.type === "resistance"
                ? result.resistances
                : effect.type === "immunity"
                    ? result.immunities
                    : null;
            if (!effectTypes) return;

            const valuesField = effect.type === "immunity" ? "conditions" : "damageTypes";
            effectTypes.push(...asList(resolveEffectDetail(feature, effect, valuesField)));
            if (effect.type === "resistance" && Array.isArray(effect.displayOrder)) {
                resistanceDisplayOrders.push(...effect.displayOrder);
            }
        });

        if (!configuredResistance) {
            result.resistances.push(...asList(feature.details?.Resistances));
        }
        if (!configuredImmunity) {
            result.immunities.push(...asList(feature.details?.Immunities));
        }
    });

    result.resistances = [...new Set(result.resistances)];
    result.immunities = [...new Set(result.immunities)];
    const resistanceOrder = [...new Set(resistanceDisplayOrders)];
    if (resistanceOrder.length > 0) {
        const orderIndex = new Map(resistanceOrder.map((type, index) => [type, index]));
        result.resistances = result.resistances
            .map((type, index) => ({ type, index }))
            .sort((left, right) =>
                (orderIndex.get(left.type) ?? Number.MAX_SAFE_INTEGER) -
                    (orderIndex.get(right.type) ?? Number.MAX_SAFE_INTEGER) ||
                left.index - right.index
            )
            .map(({ type }) => type);
    }
    return result;
};

export const resolveFeatureCombatEffects = (
    features,
    activeFeatureIds = [],
    featureChoices = {}
) => (features || []).flatMap(feature =>
    (feature.automation?.effects || [])
        .filter(effect =>
            ["combat_action", "combat_tag"].includes(effect.type) &&
            effectIsActive(feature, effect, activeFeatureIds) &&
            requiredFeaturesAreActive(features, effect, activeFeatureIds) &&
            requiredFeatureChoiceIsSelected(features, effect, featureChoices)
        )
        .map((effect, index) => ({
            id: `${feature.id}-${effect.type}-${index}`,
            type: effect.type,
            actionType: effect.actionType,
            name: effect.name,
            description: resolveEffectDetail(feature, effect, "description") || ""
        }))
);

export const resolveFeatureWidgetTags = (
    features,
    widget,
    activeFeatureIds = [],
    featureChoices = {}
) => (features || []).flatMap(feature =>
    (feature.automation?.effects || [])
        .filter(effect =>
            effect.type === "widget_tag" &&
            effect.widget === widget &&
            effectIsActive(feature, effect, activeFeatureIds) &&
            requiredFeaturesAreActive(features, effect, activeFeatureIds) &&
            requiredFeatureChoiceIsSelected(features, effect, featureChoices)
        )
        .map((effect, index) => ({
            id: `${feature.id}-widget-tag-${index}`,
            featureId: feature.id,
            ruleId: feature.ruleId || feature.id,
            name: effect.name || feature.name,
            description: resolveEffectDetail(feature, effect, "description") ||
                feature.summary ||
                ""
        }))
);

export const resolveFeatureWeaponAttackModifiers = (
    features,
    activeFeatureIds = [],
    context = {}
) => (features || []).flatMap(feature =>
    (feature.automation?.effects || [])
        .filter(effect =>
            effect.type === "weapon_attack_modifier" &&
            effectIsActive(feature, effect, activeFeatureIds) &&
            requiredFeaturesAreActive(features, effect, activeFeatureIds) &&
            effect.attackType === context.attackType &&
            (!effect.requiresMelee || context.isMelee) &&
            asList(effect.weaponPropertiesAnyOf).some(requiredProperty =>
                asList(context.weaponProperties).some(weaponProperty =>
                    String(weaponProperty).toLowerCase().startsWith(
                        String(requiredProperty).toLowerCase()
                    )
                )
            )
        )
        .map(effect => ({
            reachBonus: Number(effect.reachBonus) || 0,
            damageIndicator: effect.damageIndicator || null
        }))
);

const getArmorRules = (item, armorRules) =>
    armorRules?.[item?.name] || armorRules?.[item?.base_item] || null;

const itemNameIncludesAny = (item, fragments) => {
    const names = [item?.name, item?.base_item]
        .filter(name => typeof name === "string")
        .map(name => name.toLowerCase());

    return fragments.some(fragment =>
        names.some(name => name.includes(String(fragment).toLowerCase()))
    );
};

const isEquippedArmor = (item, armorRules, ignoredNameFragments) => {
    if (!item?.equipped || itemNameIncludesAny(item, ignoredNameFragments)) return false;

    const category = String(item.category || "").toLowerCase();
    return Boolean(getArmorRules(item, armorRules)?.type) || category.includes("armor");
};

export const resolveFeatureArmorClass = (
    features,
    inventoryItems,
    armorRules,
    abilities,
    flatModifier = 0
) => {
    const effect = (features || [])
        .flatMap(feature => feature.automation?.effects || [])
        .find(candidate => candidate.type === "armor_class");

    if (!effect) return null;

    const ignoredNameFragments = asList(effect.ignoreEquippedItemNamesContaining);
    if (
        effect.requiresUnarmored &&
        (inventoryItems || []).some(item =>
            isEquippedArmor(item, armorRules, ignoredNameFragments)
        )
    ) {
        return null;
    }

    const abilityBonus = asList(effect.abilityModifiers).reduce(
        (total, ability) => total + Math.floor(((abilities?.[ability] ?? 10) - 10) / 2),
        0
    );
    const shieldBonus = (inventoryItems || []).reduce((total, item) => {
        if (!item?.equipped || getArmorRules(item, armorRules)?.type !== "Shield") {
            return total;
        }
        return total + (getArmorRules(item, armorRules)?.bonus || 2);
    }, 0);

    return Number(effect.base || 0) + abilityBonus + shieldBonus + Number(flatModifier || 0);
};

export const resolveFeatureRestChoiceChange = (feature, restType) => {
    const change = feature?.automation?.restChoiceChange;
    const count = Number(change?.count);

    if (change?.restType !== restType || !Number.isInteger(count) || count < 1) {
        return null;
    }

    return {
        count,
        description: change.description || ""
    };
};

export const grantFeatureRestChoiceChanges = (
    features,
    restType,
    currentTokens,
    featureChoices
) => {
    const nextTokens = { ...(currentTokens || {}) };

    (features || []).forEach(feature => {
        const change = resolveFeatureRestChoiceChange(feature, restType);
        const choice = featureChoices?.[feature.id];
        const selectedChoices = Array.isArray(choice) ? choice : (choice ? [choice] : []);

        if (change && selectedChoices.length > 0) {
            nextTokens[feature.id] = change.count;
        }
    });

    return nextTokens;
};

export const consumeFeatureRestChoiceChange = (currentTokens, featureId) => {
    const remaining = Number(currentTokens?.[featureId] || 0);
    if (!Number.isInteger(remaining) || remaining < 1) return null;

    const nextTokens = { ...currentTokens };
    if (remaining === 1) {
        delete nextTokens[featureId];
    } else {
        nextTokens[featureId] = remaining - 1;
    }

    return nextTokens;
};
