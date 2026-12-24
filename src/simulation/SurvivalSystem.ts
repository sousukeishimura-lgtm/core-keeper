import { ALL_SKILLS, SKILL_CONFIG, getItemDef, getSkillDef } from '../data/registry';
import {
  ActiveFoodBuff,
  CookingCodexEntry,
  SkillId,
  SkillProgress,
  SkillsState,
} from '../types/entity';
import { CookedDishData, FoodBuffSpec, FoodQuality, ItemDef } from '../types/item';

export interface ComputedSkillBonuses {
  miningFlat: number;
  miningDamagePct: number;
  meleeDamagePct: number;
  rangedDamagePct: number;
  magicDamagePct: number;
  allDamagePct: number;
  armorFlat: number;
  armorPct: number;
  maxHpFlat: number;
  moveSpeedPct: number;
  critChance: number;
  blockBonusPct: number;
  hpRegenPerSec: number;
  wellFedThresholdReduction: number;
  cookingQualityBonus: number;
  extraDishChance: number;
  extraHarvestChance: number;
  rareHarvestChance: number;
  extraOreChance: number;
  rareFishChance: number;
  summonBonusPct: number;
  explosiveDamagePct: number;
  foodDurationPct: number;
  foodHealPct: number;
  hungerStrideBonus: number;
}

export interface HungerStatus {
  state: 'well_fed' | 'normal' | 'starving';
  wellFedThreshold: number;
  damageMultiplier: number;
  maxHpMultiplier: number;
  deltaPct: number; // +5, 0, or -1..-25
}

/**
 * Exact XP required to advance from `level` to `level + 1`.
 * For Cooking (`isCookingCurve`), sum_{level=1..99} === 5,000 XP exactly (Section 5.3).
 */
export function getSkillXpToNextLevel(skillId: SkillId, level: number): number {
  const maxLv = SKILL_CONFIG.maxLevel;
  if (level >= maxLv) return 0;
  const def = getSkillDef(skillId);
  if (def.isCookingCurve) {
    // sum_{1..99} lvl = 4950; adding +1 for lvl >= 50 (50 terms) yields exactly 5,000 XP total!
    return level + (level >= 50 ? 1 : 0);
  }
  return Math.max(1, Math.round(def.xpBase + (level - 1) * def.xpPerLevel));
}

export function createInitialSkillsState(): SkillsState {
  const state = {} as SkillsState;
  for (const def of ALL_SKILLS) {
    state[def.id] = {
      level: 1,
      xp: 0,
      totalXp: 0,
      xpNext: getSkillXpToNextLevel(def.id, 1),
      talents: {},
    };
  }
  return state;
}

export function normalizeSkillsState(partial?: Partial<SkillsState>): SkillsState {
  const base = createInitialSkillsState();
  if (!partial) return base;
  for (const def of ALL_SKILLS) {
    const incoming = partial[def.id];
    if (incoming) {
      const rawLevel =
        typeof incoming.level === 'number' && Number.isFinite(incoming.level) ? incoming.level : 1;
      const clampedLevel = Math.max(1, Math.min(SKILL_CONFIG.maxLevel, Math.floor(rawLevel)));
      const rawXp = typeof incoming.xp === 'number' && Number.isFinite(incoming.xp) ? incoming.xp : 0;
      const rawTotalXp =
        typeof incoming.totalXp === 'number' && Number.isFinite(incoming.totalXp)
          ? incoming.totalXp
          : 0;

      const maxPoints = getTotalTalentPoints(clampedLevel);
      const validTalents: Record<string, number> = {};
      const incomingTalents =
        incoming.talents && typeof incoming.talents === 'object' ? incoming.talents : {};
      let spent = 0;
      for (const talent of def.talents) {
        if (spent >= maxPoints) break;
        const rawRank = incomingTalents[talent.id];
        if (typeof rawRank !== 'number' || !Number.isFinite(rawRank)) continue;
        const clampedRank = Math.max(0, Math.min(talent.maxRank, Math.floor(rawRank)));
        const allowed = Math.min(clampedRank, maxPoints - spent);
        if (allowed > 0) {
          validTalents[talent.id] = allowed;
          spent += allowed;
        }
      }

      base[def.id] = {
        level: clampedLevel,
        xp: Math.max(0, rawXp),
        totalXp: Math.max(0, rawTotalXp),
        xpNext: getSkillXpToNextLevel(def.id, clampedLevel),
        talents: validTalents,
      };
    }
  }
  return base;
}

export function addSkillXp(
  skills: SkillsState,
  skillId: SkillId,
  amount: number,
): { leveledUp: boolean; levelsGained: number; newLevel: number; newTalentPoints: number } {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { leveledUp: false, levelsGained: 0, newLevel: skills[skillId].level, newTalentPoints: 0 };
  }
  const prog = skills[skillId];
  const prevTalents = getTotalTalentPoints(prog.level);
  const startLevel = prog.level;
  prog.totalXp += amount;

  if (prog.level >= SKILL_CONFIG.maxLevel) {
    prog.xp = 0;
    prog.xpNext = 0;
    return { leveledUp: false, levelsGained: 0, newLevel: prog.level, newTalentPoints: 0 };
  }

  prog.xp += amount;
  while (prog.level < SKILL_CONFIG.maxLevel && prog.xp >= prog.xpNext && prog.xpNext > 0) {
    prog.xp -= prog.xpNext;
    prog.level += 1;
    prog.xpNext = getSkillXpToNextLevel(skillId, prog.level);
  }
  if (prog.level >= SKILL_CONFIG.maxLevel) {
    prog.xp = 0;
    prog.xpNext = 0;
  }

  const levelsGained = prog.level - startLevel;
  const newTalentPoints = Math.max(0, getTotalTalentPoints(prog.level) - prevTalents);
  return {
    leveledUp: levelsGained > 0,
    levelsGained,
    newLevel: prog.level,
    newTalentPoints,
  };
}

/**
 * Exact Section 5.3 rule: 1 talent point per 5 levels, max 20 points per skill (at Lv 100).
 */
export function getTotalTalentPoints(level: number): number {
  return Math.min(
    SKILL_CONFIG.maxTalentPointsPerSkill,
    Math.floor(Math.max(1, level) / SKILL_CONFIG.levelsPerTalentPoint),
  );
}

export function getSpentTalentPoints(progress: SkillProgress): number {
  let spent = 0;
  for (const val of Object.values(progress.talents)) {
    spent += Math.max(0, Math.floor(val));
  }
  return spent;
}

export function getAvailableTalentPoints(progress: SkillProgress): number {
  return Math.max(0, getTotalTalentPoints(progress.level) - getSpentTalentPoints(progress));
}

export function allocateTalentPoint(
  skills: SkillsState,
  skillId: SkillId,
  talentId: string,
): { ok: boolean; reason?: string } {
  const def = getSkillDef(skillId);
  const talent = def.talents.find((t) => t.id === talentId);
  if (!talent) return { ok: false, reason: '存在しないタレントです' };

  const prog = skills[skillId];
  if (getAvailableTalentPoints(prog) <= 0) {
    return { ok: false, reason: '利用可能なタレントポイントがありません (5Lv毎に+1P)' };
  }

  const currentRank = prog.talents[talentId] ?? 0;
  if (currentRank >= talent.maxRank) {
    return { ok: false, reason: 'このタレントは最大ランクです' };
  }

  prog.talents[talentId] = currentRank + 1;
  return { ok: true };
}

/**
 * Exact Section 5.3 rule: Reset a skill's talents for 200 Ancient Coins.
 */
export function resetSkillTalents(
  skills: SkillsState,
  skillId: SkillId,
  availableCoins: number,
): { ok: boolean; coinsSpent: number; refundedPoints: number; reason?: string } {
  const prog = skills[skillId];
  const spent = getSpentTalentPoints(prog);
  if (spent <= 0) {
    return { ok: false, coinsSpent: 0, refundedPoints: 0, reason: '振り分け済みポイントがありません' };
  }
  const cost = SKILL_CONFIG.talentResetCoinCost;
  if (availableCoins < cost) {
    return {
      ok: false,
      coinsSpent: 0,
      refundedPoints: 0,
      reason: `古代コインが不足しています (${cost}枚必要)`,
    };
  }
  prog.talents = {};
  return { ok: true, coinsSpent: cost, refundedPoints: spent };
}

export function computeSkillBonuses(skills: SkillsState): ComputedSkillBonuses {
  const bonuses: ComputedSkillBonuses = {
    miningFlat: 0,
    miningDamagePct: 0,
    meleeDamagePct: 0,
    rangedDamagePct: 0,
    magicDamagePct: 0,
    allDamagePct: 0,
    armorFlat: 0,
    armorPct: 0,
    maxHpFlat: 0,
    moveSpeedPct: 0,
    critChance: 0,
    blockBonusPct: 0,
    hpRegenPerSec: 0,
    wellFedThresholdReduction: 0,
    cookingQualityBonus: 0,
    extraDishChance: 0,
    extraHarvestChance: 0,
    rareHarvestChance: 0,
    extraOreChance: 0,
    rareFishChance: 0,
    summonBonusPct: 0,
    explosiveDamagePct: 0,
    foodDurationPct: 0,
    foodHealPct: 0,
    hungerStrideBonus: 0,
  };

  // Level-based passive bonuses (all 12 skills, Section 5.3)
  bonuses.miningFlat += skills.mining.level * getSkillDef('mining').passivePerLevel;
  bonuses.moveSpeedPct += skills.running.level * getSkillDef('running').passivePerLevel;
  bonuses.meleeDamagePct += skills.melee.level * getSkillDef('melee').passivePerLevel;
  bonuses.maxHpFlat += skills.vitality.level * getSkillDef('vitality').passivePerLevel;
  bonuses.armorPct += skills.crafting.level * getSkillDef('crafting').passivePerLevel;
  bonuses.rangedDamagePct += skills.ranged.level * getSkillDef('ranged').passivePerLevel;
  bonuses.extraHarvestChance += skills.farming.level * getSkillDef('farming').passivePerLevel;
  bonuses.rareFishChance += skills.fishing.level * getSkillDef('fishing').passivePerLevel;
  bonuses.extraDishChance += skills.cooking.level * getSkillDef('cooking').passivePerLevel;
  bonuses.magicDamagePct += skills.magic.level * getSkillDef('magic').passivePerLevel;
  bonuses.summonBonusPct += skills.summoning.level * getSkillDef('summoning').passivePerLevel;
  bonuses.explosiveDamagePct += skills.explosives.level * getSkillDef('explosives').passivePerLevel;

  // Talent-based bonuses
  for (const def of ALL_SKILLS) {
    const prog = skills[def.id];
    if (!prog) continue;
    for (const talent of def.talents) {
      const rank = prog.talents[talent.id] ?? 0;
      if (rank <= 0) continue;
      const val = rank * talent.valuePerRank;
      const key = talent.effectKey as keyof ComputedSkillBonuses;
      if (key in bonuses) {
        bonuses[key] += val;
      }
    }
  }

  return bonuses;
}

/**
 * Rolls extra ore drops when mining an ore wall using `extraOreChance` (mining talent).
 */
export function rollExtraOreDrops(
  drops: { itemId: string; count: number }[],
  extraOreChance: number,
  rng: () => number = Math.random,
): { itemId: string; count: number }[] {
  if (extraOreChance <= 0) return [];
  const bonus: { itemId: string; count: number }[] = [];
  const guaranteed = Math.floor(extraOreChance);
  const fractional = extraOreChance - guaranteed;

  for (const d of drops) {
    const def = getItemDef(d.itemId);
    if (def?.category !== 'ore') continue;
    const extraCount = guaranteed + (fractional > 0 && rng() < fractional ? 1 : 0);
    if (extraCount > 0) {
      bonus.push({ itemId: d.itemId, count: extraCount });
    }
  }
  return bonus;
}

/**
 * Rolls extra harvest and rare/golden harvest drops when harvesting crops/mushrooms
 * using `extraHarvestChance` and `rareHarvestChance` (farming level passive & talents).
 */
export function rollHarvestBonusDrops(
  baseItemId: string,
  extraHarvestChance: number,
  rareHarvestChance: number,
  rng: () => number = Math.random,
): { itemId: string; count: number }[] {
  const bonus: { itemId: string; count: number }[] = [];
  if (extraHarvestChance > 0) {
    const guaranteed = Math.floor(extraHarvestChance);
    const fractional = extraHarvestChance - guaranteed;
    const extraCount = guaranteed + (fractional > 0 && rng() < fractional ? 1 : 0);
    if (extraCount > 0) {
      bonus.push({ itemId: baseItemId, count: extraCount });
    }
  }
  if (rareHarvestChance > 0 && rng() < rareHarvestChance) {
    const rareItemId =
      baseItemId === 'cave_berry' ? 'golden_berry' : 'golden_mushroom';
    bonus.push({ itemId: rareItemId, count: 1 });
  }
  return bonus;
}

/**
 * Rolls a bonus rare fish (`abyssal_fish`) when harvesting a fish trap using `rareFishChance`.
 */
export function rollRareFishBonus(
  rareFishChance: number,
  rng: () => number = Math.random,
): { itemId: string; count: number } | null {
  if (rareFishChance <= 0) return null;
  if (rng() < rareFishChance) {
    return { itemId: 'abyssal_fish', count: 1 };
  }
  return null;
}

/**
 * Exact Section 5.3 Hunger status rules:
 * - Well-Fed: hunger >= max(50, 75 - cookingWellFedTalent*5) -> +5% Damage & +5% Max HP
 * - Starving: hunger < 25 -> -(25 - hunger)% Damage & Max HP (down to -25% at 0)
 */
export function computeHungerStatus(
  hunger: number,
  wellFedThresholdReduction = 0,
): HungerStatus {
  const clamped = Math.max(0, Math.min(SKILL_CONFIG.hungerMax, hunger));
  const wellFedThreshold = Math.max(
    SKILL_CONFIG.wellFedMinThreshold,
    SKILL_CONFIG.wellFedBaseThreshold - wellFedThresholdReduction,
  );

  if (clamped >= wellFedThreshold) {
    const bonus = SKILL_CONFIG.wellFedBonusPct;
    return {
      state: 'well_fed',
      wellFedThreshold,
      damageMultiplier: 1 + bonus,
      maxHpMultiplier: 1 + bonus,
      deltaPct: Math.round(bonus * 100),
    };
  }

  if (clamped < SKILL_CONFIG.starvingThreshold) {
    const deficit = SKILL_CONFIG.starvingThreshold - clamped;
    const mult = Math.max(0.75, 1 - deficit / 100);
    return {
      state: 'starving',
      wellFedThreshold,
      damageMultiplier: mult,
      maxHpMultiplier: mult,
      deltaPct: -Math.round(deficit),
    };
  }

  return {
    state: 'normal',
    wellFedThreshold,
    damageMultiplier: 1,
    maxHpMultiplier: 1,
    deltaPct: 0,
  };
}

/**
 * Exact Section 5.3 walking hunger drain:
 * -1 hunger per 20 tiles walked (40 in Casual Mode); paused while mounted.
 */
export function stepWalkingHungerDrain(
  currentWalkAccum: number,
  movedDist: number,
  options: { casualMode?: boolean; isMounted?: boolean; strideBonus?: number } = {},
): { hungerLost: number; nextWalkAccum: number } {
  if (options.isMounted || movedDist <= 0) {
    return { hungerLost: 0, nextWalkAccum: currentWalkAccum };
  }
  const baseStride = options.casualMode
    ? SKILL_CONFIG.hungerTilesPerPointCasual
    : SKILL_CONFIG.hungerTilesPerPointNormal;
  const tilesPerPoint = Math.max(1, baseStride + (options.strideBonus ?? 0));
  const total = currentWalkAccum + movedDist;
  const hungerLost = Math.floor(total / tilesPerPoint);
  const nextWalkAccum = total - hungerLost * tilesPerPoint;
  return { hungerLost, nextWalkAccum };
}

export function isGoldenOrLegendaryIngredient(item: ItemDef): boolean {
  return Boolean(item.isGolden || item.isLegendary);
}

export function canonicalPairKey(id1: string, id2: string): { key: string; sorted: [string, string] } {
  const sorted: [string, string] = id1 <= id2 ? [id1, id2] : [id2, id1];
  return { key: `${sorted[0]}+${sorted[1]}`, sorted };
}

export function rollCookingQuality(
  qualityBonus = 0,
  rng: () => number = Math.random,
): FoodQuality {
  const epicChance = Math.min(0.65, SKILL_CONFIG.cookingBaseEpicChance + qualityBonus * 0.45);
  const rareChance = Math.min(0.85, SKILL_CONFIG.cookingBaseRareChance + qualityBonus);
  const roll = rng();
  if (roll < epicChance) return 'epic';
  if (roll < epicChance + rareChance) return 'rare';
  return 'normal';
}

function roundPct(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function roundOneDecimal(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Exact Section 5.3 2-Slot Cooking Synthesis Algorithm:
 * 1. Order-independent (I1, I2) -> canonical pair.
 * 2. Permanent Max HP once-per-character bonuses are SUMMED and NEVER multiplied by quality/golden.
 * 3. Other buff effects take Math.max(I1, I2) per buff type (distinct buff types are both kept).
 * 4. Quality multiplier (Normal 1.0x / Rare 1.25x / Epic 1.50x) applied BEFORE rounding.
 * 5. If BOTH ingredients are Golden or Legendary, multiply additionally by 1.15x BEFORE rounding.
 */
export function synthesizeCookedDish(
  itemId1: string,
  itemId2: string,
  quality: FoodQuality = 'normal',
  durationBonusPct = 0,
): CookedDishData | null {
  const raw1 = getItemDef(itemId1);
  const raw2 = getItemDef(itemId2);
  if (!raw1 || !raw2 || !raw1.isCookable || !raw2.isCookable) return null;

  const { key, sorted } = canonicalPairKey(itemId1, itemId2);
  const d1 = getItemDef(sorted[0])!;
  const d2 = getItemDef(sorted[1])!;

  const dualGoldenBonus = isGoldenOrLegendaryIngredient(d1) && isGoldenOrLegendaryIngredient(d2);
  const qualityMult = SKILL_CONFIG.cookingQualityMultipliers[quality] ?? 1.0;
  const totalMult = qualityMult * (dualGoldenBonus ? SKILL_CONFIG.cookingDualGoldenMultiplier : 1.0);

  // Permanent Max HP bonuses: summed across unique lifetime-once ingredients, unaffected by quality/golden multipliers
  const permIds: string[] = [];
  let permanentMaxHpBonus = 0;
  if (d1.permanentMaxHpOnce && d1.permanentMaxHpOnce > 0) {
    permIds.push(d1.id);
    permanentMaxHpBonus += d1.permanentMaxHpOnce;
  }
  if (d2.permanentMaxHpOnce && d2.permanentMaxHpOnce > 0 && d2.id !== d1.id) {
    permIds.push(d2.id);
    permanentMaxHpBonus += d2.permanentMaxHpOnce;
  }

  // Hunger & HP restore combine both ingredients and scale with quality + dual-golden before rounding
  const baseHunger = (d1.hungerRestore ?? 12) + (d2.hungerRestore ?? 12);
  const baseHp = (d1.hpRestore ?? 10) + (d2.hpRestore ?? 10);
  const hungerRestore = Math.min(100, Math.round(baseHunger * totalMult));
  const hpRestore = Math.round(baseHp * totalMult);

  // Buff synthesis: identical buff types use Math.max(I1, I2) only, scaled pre-rounding
  const b1 = d1.cookBuffs ?? {};
  const b2 = d2.cookBuffs ?? {};
  const buffs: FoodBuffSpec = {};

  const maxDamage = Math.max(b1.damagePct ?? 0, b2.damagePct ?? 0);
  if (maxDamage > 0) buffs.damagePct = roundPct(maxDamage * totalMult);

  const maxMining = Math.max(b1.miningPct ?? 0, b2.miningPct ?? 0);
  if (maxMining > 0) buffs.miningPct = roundPct(maxMining * totalMult);

  const maxArmor = Math.max(b1.armorFlat ?? 0, b2.armorFlat ?? 0);
  if (maxArmor > 0) buffs.armorFlat = Math.round(maxArmor * totalMult);

  const maxSpeed = Math.max(b1.moveSpeedPct ?? 0, b2.moveSpeedPct ?? 0);
  if (maxSpeed > 0) buffs.moveSpeedPct = roundPct(maxSpeed * totalMult);

  const maxCrit = Math.max(b1.critPct ?? 0, b2.critPct ?? 0);
  if (maxCrit > 0) buffs.critPct = roundPct(maxCrit * totalMult);

  const maxRegen = Math.max(b1.hpRegenPerSec ?? 0, b2.hpRegenPerSec ?? 0);
  if (maxRegen > 0) buffs.hpRegenPerSec = roundOneDecimal(maxRegen * totalMult);

  const baseDuration = Math.max(b1.durationSec ?? 0, b2.durationSec ?? 0, 90);
  buffs.durationSec = Math.round(baseDuration * (1 + durationBonusPct));

  const qualityLabel =
    quality === 'epic' ? '極上' : quality === 'rare' ? '上質' : '';
  const prefix = d1.cookPrefix ?? d1.name;
  const suffix = d2.cookSuffix ?? 'の鍋料理';
  const goldenTag = dualGoldenBonus && !prefix.startsWith('黄金') ? '黄金' : '';
  const dishName = `${qualityLabel}${goldenTag}${prefix}${suffix}`;

  return {
    pairKey: key,
    ingredientIds: sorted,
    dishName,
    quality,
    dualGoldenBonus,
    hungerRestore,
    hpRestore,
    permanentMaxHpBonus,
    permanentHpSourceIds: permIds,
    buffs,
  };
}

const QUALITY_RANK: Record<FoodQuality, number> = { normal: 1, rare: 2, epic: 3 };

export function recordCookingCodex(
  codex: CookingCodexEntry[],
  dish: CookedDishData,
): CookingCodexEntry[] {
  const existing = codex.find((e) => e.pairKey === dish.pairKey);
  if (existing) {
    existing.timesCooked += 1;
    if (QUALITY_RANK[dish.quality] > QUALITY_RANK[existing.bestQuality]) {
      existing.bestQuality = dish.quality;
      existing.dishName = dish.dishName;
    }
    return codex;
  }
  codex.push({
    pairKey: dish.pairKey,
    ingredientIds: [...dish.ingredientIds] as [string, string],
    dishName: dish.dishName,
    bestQuality: dish.quality,
    timesCooked: 1,
  });
  return codex;
}

export function createActiveFoodBuff(dish: CookedDishData): ActiveFoodBuff | null {
  const dur = dish.buffs.durationSec ?? 0;
  const hasAnyBuff =
    (dish.buffs.damagePct ?? 0) > 0 ||
    (dish.buffs.miningPct ?? 0) > 0 ||
    (dish.buffs.armorFlat ?? 0) > 0 ||
    (dish.buffs.moveSpeedPct ?? 0) > 0 ||
    (dish.buffs.critPct ?? 0) > 0 ||
    (dish.buffs.hpRegenPerSec ?? 0) > 0;
  if (!hasAnyBuff || dur <= 0) return null;
  return {
    dishName: dish.dishName,
    quality: dish.quality,
    remainingSec: dur,
    maxDurationSec: dur,
    buffs: { ...dish.buffs },
  };
}

/**
 * Applies lifetime-once permanent Max HP bonuses from a dish's source ingredient IDs.
 * Returns the newly gained permanent Max HP amount (0 if already consumed earlier).
 */
export function applyPermanentHpSources(
  consumedIds: string[],
  sourceIds: string[],
): number {
  let gained = 0;
  for (const id of sourceIds) {
    if (consumedIds.includes(id)) continue;
    const def = getItemDef(id);
    if (def?.permanentMaxHpOnce && def.permanentMaxHpOnce > 0) {
      consumedIds.push(id);
      gained += def.permanentMaxHpOnce;
    }
  }
  return gained;
}
