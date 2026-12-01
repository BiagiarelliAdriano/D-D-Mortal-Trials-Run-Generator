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

export const resolveFeatureActivation = (feature, fallbackLevel = 1) => {
    const activation = feature?.automation?.activation;
    const level = getFeatureLevel(feature, fallbackLevel);
    const usesDetail = activation?.usesDetail ??
        (feature?.details?.uses !== undefined ? "uses" : null);

    return {
        mode: activation?.mode ?? null,
        action: activation?.action ?? null,
        maxUses: usesDetail
            ? resolveScalingValue(feature.details?.[usesDetail], level)
            : null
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
    return detailKey ? feature.details?.[detailKey] : effect[field];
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
            asList(effect.abilities).some(
                effectAbility => String(effectAbility).toLowerCase() === String(ability).toLowerCase()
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

export const resolveFeatureDamageBonuses = (
    features,
    activeFeatureIds = [],
    context,
    fallbackLevel = 1
) => (features || []).flatMap(feature =>
    (feature.automation?.effects || [])
        .filter(effect =>
            effect.type === "damage_bonus" &&
            effectIsActive(feature, effect, activeFeatureIds) &&
            matchesCondition(effect.condition, context)
        )
        .map(effect => {
            const value = resolveEffectDetail(feature, effect, "value");
            const level = getFeatureLevel(feature, fallbackLevel);
            const amount = typeof value === "object"
                ? resolveScalingValue(value, level)
                : value;

            return {
                amount: Number(amount) || 0,
                label: effect.label || `${feature.name} Damage`
            };
        })
        .filter(bonus => bonus.amount !== 0)
);

export const resolveFeatureDefenses = (features, activeFeatureIds = []) => {
    const result = { resistances: [], immunities: [] };

    (features || []).forEach(feature => {
        const effects = feature.automation?.effects || [];
        const configuredResistance = effects.some(effect => effect.type === "resistance");
        const configuredImmunity = effects.some(effect => effect.type === "immunity");

        effects.forEach(effect => {
            if (!effectIsActive(feature, effect, activeFeatureIds)) return;
            const effectTypes = effect.type === "resistance"
                ? result.resistances
                : effect.type === "immunity"
                    ? result.immunities
                    : null;
            if (!effectTypes) return;

            const damageTypes = asList(resolveEffectDetail(feature, effect, "damageTypes"));
            effectTypes.push(...damageTypes);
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
    return result;
};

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
