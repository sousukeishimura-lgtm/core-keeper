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

export interface StagedEnemyMultipliers {
  stage: 0 | 1 | 2 | 3;
  hpMult: number;
  damageMult: number;
  speedMult: number;
  cooldownMult: number;
  contactDmgMult: number;
  attackTokens: number;
}

export function computeStagedEnemyMultipliers(params: {
  distFromCore: number;
  defeatedBossCount: number;
  hardMode: boolean;
  onlinePlayerCount?: number;
}): StagedEnemyMultipliers {
  const { distFromCore, defeatedBossCount, hardMode, onlinePlayerCount = 1 } = params;
  let stage: 0 | 1 | 2 | 3 = 0;
  let hpMult = 0.65;
  let damageMult = 0.55;
  let speedMult = 0.85;
  let cooldownMult = 1.25;
  let contactDmgMult = 0.5;
  let attackTokens = 2;

  if (distFromCore >= 1000 || defeatedBossCount >= 6) {
    stage = 3; hpMult = 1.15; damageMult = 1.1; speedMult = 1.05;
    cooldownMult = 0.95; contactDmgMult = 0.65; attackTokens = 5;
  } else if (distFromCore >= 470 || defeatedBossCount >= 3) {
    stage = 2; hpMult = 1.0; damageMult = 0.95; speedMult = 1.0;
    cooldownMult = 1.0; contactDmgMult = 0.6; attackTokens = 4;
  } else if (distFromCore >= 150 || defeatedBossCount >= 1) {
    stage = 1; hpMult = 0.85; damageMult = 0.75; speedMult = 0.95;
    cooldownMult = 1.1; contactDmgMult = 0.55; attackTokens = 3;
  }

  if (hardMode) {
    hpMult *= 1.5;
    damageMult *= 1.4;
    speedMult = Math.max(speedMult, 1.05);
    attackTokens = 6;
  }
  if (onlinePlayerCount > 1) {
    hpMult *= Math.min(2.2, 1 + 0.3 * (onlinePlayerCount - 1));
  }
  return { stage, hpMult, damageMult, speedMult, cooldownMult, contactDmgMult, attackTokens };
}

/**
 * Exact Section 5.2 Hard Mode scaling: Enemy HP 2.0x, Enemy Damage 2.0x.
 * When `stageMult` is provided, applies staged distance/progression multipliers instead.
 */
export function getScaledEnemyStats(
  def: EnemyDef,
  hardMode: boolean,
  stageMult?: Pick<StagedEnemyMultipliers, 'hpMult' | 'damageMult'>,
): { maxHp: number; damage: number } {
  if (stageMult) {
    return {
      maxHp: Math.max(1, Math.round(def.maxHp * stageMult.hpMult)),
      damage: Math.max(1, Math.round(def.damage * stageMult.damageMult)),
    };
  }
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

export const BOSS_LEASH_HOME_DIST = 48;
export const BOSS_LEASH_PLAYER_DIST = 36;

/**
 * Returns true when a boss has strayed too far from its home anchor or lost player aggro distance,
 * preventing terrain-phasing bosses from escaping into infinity.
 */
export function shouldBossLeash(
  enemy: { isBoss: boolean; x: number; y: number; homeX: number; homeY: number },
  playerX: number,
  playerY: number,
  maxHomeDist = BOSS_LEASH_HOME_DIST,
  maxPlayerDist = BOSS_LEASH_PLAYER_DIST,
): boolean {
  if (!enemy.isBoss) return false;
  const homeDist = Math.hypot(enemy.x - enemy.homeX, enemy.y - enemy.homeY);
  if (homeDist >= maxHomeDist) return true;
  const playerDist = Math.hypot(playerX - enemy.x, playerY - enemy.y);
  if (playerDist >= maxPlayerDist && homeDist > 1.5) return true;
  return false;
}

/**
 * Rescales an existing living enemy's maxHp, current hp (preserving HP ratio), and damage
 * immediately when Hard Mode is toggled.
 */
export function rescaleEnemyForHardMode(
  enemy: { state: string; hp: number; maxHp: number; damage: number },
  def: EnemyDef,
  hardMode: boolean,
  stageMult?: Pick<StagedEnemyMultipliers, 'hpMult' | 'damageMult'>,
): void {
  if (enemy.state === 'dying') return;
  const scaled = getScaledEnemyStats(def, hardMode, stageMult);
  const ratio = enemy.maxHp > 0 ? Math.max(0, Math.min(1, enemy.hp / enemy.maxHp)) : 1;
  enemy.maxHp = scaled.maxHp;
  enemy.hp = Math.max(1, Math.round(scaled.maxHp * ratio));
  enemy.damage = scaled.damage;
}

export const DEFAULT_RANGED_PROJECTILE_SPEED = 13.5;

export function getWeaponProjectileSpeed(item?: { projectileSpeed?: number } | null): number {
  if (
    item &&
    typeof item.projectileSpeed === 'number' &&
    Number.isFinite(item.projectileSpeed) &&
    item.projectileSpeed > 0
  ) {
    return item.projectileSpeed;
  }
  return DEFAULT_RANGED_PROJECTILE_SPEED;
}

export function computeEnemyContactDamage(enemyDamage: number, contactDmgMult = 0.75): number {
  return Math.max(1, Math.round(enemyDamage * contactDmgMult));
}


