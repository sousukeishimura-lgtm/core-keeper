import { MINING_CONFIG } from '../data/registry';
import { EnemyDef } from '../types/entity';

export interface OutgoingDamageParams {
  baseDamage: number;
  flatBonus?: number;
  percentBonus?: number;
  critChance?: number;
  critMultiplier?: number;
  reinforced?: boolean;
  rng?: () => number;
}

export interface OutgoingDamageResult {
  damage: number;
  isCrit: boolean;
}

/**
 * Exact Section 5.2 Outgoing Damage formula:
 * Base * random[0.9, 1.1] -> +% buffs & reinforcement -> crit multiplier.
 */
export function computeOutgoingDamage(params: OutgoingDamageParams): OutgoingDamageResult {
  const rng = params.rng ?? Math.random;
  const reinforceMult = params.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1.0;
  const rawBase = (params.baseDamage + (params.flatBonus ?? 0)) * reinforceMult;
  const variance = 0.9 + rng() * 0.2;
  let dmg = rawBase * variance * (1 + (params.percentBonus ?? 0));

  const critChance = params.critChance ?? 0.05;
  const isCrit = rng() < critChance;
  if (isCrit) {
    dmg *= params.critMultiplier ?? 1.5;
  }
  return {
    damage: Math.max(1, Math.round(dmg)),
    isCrit,
  };
}

export interface IncomingDamageParams {
  rawDamage: number;
  armor: number;
  isBlocking?: boolean;
  shieldBlockReduction?: number; // 0..0.9
  bossDamageReduction?: number; // 0..0.5
  armorIgnoring?: boolean;
}

export interface IncomingDamageResult {
  finalDamage: number;
  armorMitigated: number;
  shieldMitigated: number;
  blocked: boolean;
}

/**
 * Exact Section 5.2 Armor Mitigation (75% cap) + 360-degree Shield Block (exceeds 75% cap):
 * M = min(0.75 * A, 0.75 * D_in)
 * D_after_armor = D_in - M
 * Shield & Boss reduction apply beyond the 75% armor cap.
 * Armor-ignoring damage (burn, acid, lava) bypasses armor completely.
 */
export function computeIncomingDamage(params: IncomingDamageParams): IncomingDamageResult {
  const dIn = Math.max(0, params.rawDamage);
  if (dIn <= 0) {
    return { finalDamage: 0, armorMitigated: 0, shieldMitigated: 0, blocked: false };
  }

  if (params.armorIgnoring) {
    return {
      finalDamage: Math.max(1, Math.round(dIn)),
      armorMitigated: 0,
      shieldMitigated: 0,
      blocked: false,
    };
  }

  const cap = MINING_CONFIG.armorMitigationCap; // 0.75
  const armorMitigated = Math.min(cap * Math.max(0, params.armor), cap * dIn);
  let remaining = dIn - armorMitigated;

  if (params.bossDamageReduction && params.bossDamageReduction > 0) {
    remaining *= Math.max(0, 1 - params.bossDamageReduction);
  }

  let shieldMitigated = 0;
  let blocked = false;
  if (params.isBlocking && params.shieldBlockReduction && params.shieldBlockReduction > 0) {
    const clampedReduction = Math.min(0.9, Math.max(0, params.shieldBlockReduction));
    const beforeShield = remaining;
    remaining = Math.max(1, remaining * (1 - clampedReduction));
    shieldMitigated = Math.max(0, beforeShield - remaining);
    blocked = true;
  }

  return {
    finalDamage: Math.max(1, Math.round(remaining)),
    armorMitigated: Math.round(armorMitigated),
    shieldMitigated: Math.round(shieldMitigated),
    blocked,
  };
}

/**
 * Exact Section 5.2 Hard Mode scaling: Enemy HP 2.0x, Enemy Damage 2.0x.
 */
export function getScaledEnemyStats(def: EnemyDef, hardMode: boolean): { maxHp: number; damage: number } {
  if (!hardMode) {
    return { maxHp: def.maxHp, damage: def.damage };
  }
  return {
    maxHp: Math.round(def.maxHp * MINING_CONFIG.hardModeHpMultiplier),
    damage: Math.round(def.damage * MINING_CONFIG.hardModeDamageMultiplier),
  };
}

/**
 * Rolls enemy loot drops; in Hard Mode, Boss non-guaranteed drops scale by 1.5x.
 */
export function rollEnemyDrops(
  def: EnemyDef,
  hardMode: boolean,
  rng: () => number = Math.random,
): { itemId: string; count: number }[] {
  const results: { itemId: string; count: number }[] = [];
  const bossMult = def.isBoss && hardMode ? MINING_CONFIG.hardModeBossDropMultiplier : 1.0;

  for (const entry of def.drops) {
    if (entry.guaranteed) {
      results.push({ itemId: entry.itemId, count: entry.min });
      continue;
    }
    if (entry.chance <= 0) continue;
    if (entry.chance >= 1 || rng() < entry.chance) {
      const baseCount = entry.min + Math.floor(rng() * (entry.max - entry.min + 1));
      const finalCount = Math.max(1, Math.round(baseCount * bossMult));
      results.push({ itemId: entry.itemId, count: finalCount });
    }
  }
  return results;
}
