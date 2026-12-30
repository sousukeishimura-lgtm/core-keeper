import { MINING_CONFIG, getGroundDef, getItemDef, getOverlayDef, getWallDef } from '../data/registry';
import {
  ActiveWallDamage,
  CELL_FLAG_PLAYER_PLACED,
  GroundId,
  OverlayId,
  WallId,
  getGroundId,
  getOverlayId,
  getWallId,
  isCellPlayerPlaced,
  packCell,
  setCellDamageStage,
} from '../types/world';

export interface MiningDamageInput {
  toolDamage: number;
  flatBonus?: number;
  miningLevel: number;
  percentBonuses?: number[];
  isBareHand?: boolean;
}

export interface MiningHitResult {
  hit: boolean;
  effectiveDamage: number;
  destroyed: boolean;
  resisted: boolean;
  xpGained: number;
  drops: { itemId: string; count: number }[];
  newCell: number;
  remainingHp: number;
  maxHp: number;
  soundPitch: number;
}

/**
 * Exact mining damage formula from Section 5.1:
 * D_mine = (D_tool + D_flat + Lv_mining) * (1 + sum(P_bonus))
 */
export function computeMiningDamage(input: MiningDamageInput): number {
  const flat = input.flatBonus ?? 0;
  const pctSum = (input.percentBonuses ?? []).reduce((a, b) => a + b, 0);
  const base = input.isBareHand
    ? MINING_CONFIG.bareHandDamage + input.miningLevel * 0.25
    : input.toolDamage + flat + input.miningLevel;
  return Math.floor(base * (1 + pctSum));
}

/**
 * Effective wall damage from Section 5.1:
 * - Indestructible walls (Obsidian): always 0
 * - Placed Drill: ignores mining resistance on destructible walls
 * - Bare hands: bypasses resistance subtraction for low chip damage
 * - Normal tools: D_eff = D_mine > R_wall ? D_mine - R_wall : 0
 */
export function computeEffectiveDamage(
  miningDamage: number,
  wallResistance: number,
  options: { isBareHand?: boolean; isDrill?: boolean; indestructible?: boolean } = {},
): number {
  if (options.indestructible || wallResistance >= 9_999_999) {
    return 0;
  }
  if (options.isDrill || options.isBareHand) {
    return Math.max(1, miningDamage);
  }
  if (miningDamage <= wallResistance) {
    return 0;
  }
  return miningDamage - wallResistance;
}

/**
 * Section 5.1 one-shot break threshold: D_mine >= H_wall + R_wall
 */
export function isOneShotWall(
  miningDamage: number,
  wallHp: number,
  wallResistance: number,
): boolean {
  if (wallResistance >= 9_999_999) return false;
  return miningDamage >= wallHp + wallResistance;
}

export function tileDamageKey(tx: number, ty: number): string {
  return `${tx},${ty}`;
}

export function computeDamageStage(currentHp: number, maxHp: number): number {
  if (currentHp >= maxHp || maxHp <= 0) return 0;
  const ratio = 1 - currentHp / maxHp;
  return Math.min(4, Math.max(1, Math.ceil(ratio * 4)));
}

export const PLACED_FACILITY_OVERLAY_MAX_HP = 16;

export function getRecipeCraftingXp(
  recipe: { id: string; noCraftingXp?: boolean } | undefined,
  craftedTimes = 1,
): number {
  if (!recipe || recipe.noCraftingXp) return 0;
  const times = Math.max(1, Math.floor(craftedTimes));
  return times <= 1 ? 3 : Math.min(40, times * 2);
}

export function isNaturalGlowMushroomHarvest(cell: number): boolean {
  return getOverlayId(cell) === OverlayId.GlowMushroom && !isCellPlayerPlaced(cell);
}

export function getOverlayMaxHp(overlayId: OverlayId): number {
  const ovDef = getOverlayDef(overlayId);
  if (!ovDef) return 1;
  if (
    ovDef.isChest ||
    ovDef.isStation ||
    (ovDef.isAutomation && ovDef.blocksMovement) ||
    overlayId === OverlayId.FeedingTrough ||
    overlayId === OverlayId.HardenedSap
  ) {
    return PLACED_FACILITY_OVERLAY_MAX_HP;
  }
  return 1;
}

export function isPlayerOverlappingTile(
  px: number,
  py: number,
  tx: number,
  ty: number,
  radius = 0.28,
): boolean {
  return (
    Math.floor(px - radius) <= tx &&
    Math.floor(px + radius) >= tx &&
    Math.floor(py - radius) <= ty &&
    Math.floor(py + radius) >= ty
  );
}

export function isBridgeBlockedByPlayers(
  cell: number,
  tx: number,
  ty: number,
  players: ReadonlyArray<{ x: number; y: number; hp?: number }>,
  radius = 0.28,
): boolean {
  if (getWallId(cell) !== WallId.None) return false;
  const ovDef = getOverlayDef(getOverlayId(cell));
  if (!ovDef?.isBridge) return false;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.hp !== undefined && p.hp <= 0) continue;
    if (isPlayerOverlappingTile(p.x, p.y, tx, ty, radius)) {
      return true;
    }
  }
  return false;
}

export function getEffectiveWallMaxHp(wallId: WallId, greatBarrierUnlocked = false): number {
  const wallDef = getWallDef(wallId);
  if (!wallDef) return 0;
  return wallId === WallId.GreatBarrier && greatBarrierUnlocked ? 60 : wallDef.maxHp;
}

/**
 * Applies a mining strike to a tile (Wall or breakable Overlay prop/bridge).
 */
export function applyMiningHit(
  tx: number,
  ty: number,
  cell: number,
  damageMap: Map<string, ActiveWallDamage>,
  miningDamage: number,
  isBareHand: boolean,
  nowSec: number,
  greatBarrierUnlocked = false,
): MiningHitResult {
  const groundId = getGroundId(cell);
  const wallId = getWallId(cell);
  const overlayId = getOverlayId(cell);
  const key = tileDamageKey(tx, ty);

  // Case 1: Tile has a Wall
  if (wallId !== WallId.None) {
    const wallDef = getWallDef(wallId);
    if (!wallDef) {
      return {
        hit: false,
        effectiveDamage: 0,
        destroyed: false,
        resisted: false,
        xpGained: 0,
        drops: [],
        newCell: cell,
        remainingHp: 0,
        maxHp: 0,
        soundPitch: 1,
      };
    }

    const isBarrierSealed = wallId === WallId.GreatBarrier && !greatBarrierUnlocked;
    const effectiveResistance =
      wallId === WallId.GreatBarrier && greatBarrierUnlocked ? 0 : wallDef.miningResistance;
    const effectiveMaxHp = getEffectiveWallMaxHp(wallId, greatBarrierUnlocked);

    const eff = computeEffectiveDamage(miningDamage, effectiveResistance, {
      isBareHand,
      indestructible: Boolean(wallDef.indestructible) || isBarrierSealed,
    });

    if (eff <= 0) {
      return {
        hit: true,
        effectiveDamage: 0,
        destroyed: false,
        resisted: true,
        xpGained: 0,
        drops: [],
        newCell: cell,
        remainingHp: effectiveMaxHp,
        maxHp: effectiveMaxHp,
        soundPitch: wallDef.soundPitch * 1.25,
      };
    }

    const existing = damageMap.get(key);
    const prevHp = existing ? existing.currentHp : effectiveMaxHp;
    const remainingHp = Math.max(0, prevHp - eff);
    const xpGained =
      !isCellPlayerPlaced(cell) && !isBareHand && eff >= MINING_CONFIG.xpMinEffectiveDamage ? 1 : 0;

    if (remainingHp <= 0) {
      damageMap.delete(key);
      const drops: { itemId: string; count: number }[] = [];
      if (wallDef.dropItemId) {
        drops.push({ itemId: wallDef.dropItemId, count: 1 });
      }
      if (overlayId !== OverlayId.None) {
        const overlayDef = getOverlayDef(overlayId);
        if (overlayDef?.dropItemId) {
          drops.push({ itemId: overlayDef.dropItemId, count: 1 });
        }
      }
      const clearedFlags = ((cell >>> 28) & 0x0f) & ~CELL_FLAG_PLAYER_PLACED;
      const newCell = packCell(groundId, WallId.None, OverlayId.None, 0, clearedFlags);
      return {
        hit: true,
        effectiveDamage: eff,
        destroyed: true,
        resisted: false,
        xpGained,
        drops,
        newCell,
        remainingHp: 0,
        maxHp: effectiveMaxHp,
        soundPitch: wallDef.soundPitch,
      };
    }

    damageMap.set(key, {
      tx,
      ty,
      currentHp: remainingHp,
      maxHp: effectiveMaxHp,
      lastHitTime: nowSec,
    });

    const stage = computeDamageStage(remainingHp, effectiveMaxHp);
    const newCell = setCellDamageStage(cell, stage);

    return {
      hit: true,
      effectiveDamage: eff,
      destroyed: false,
      resisted: false,
      xpGained,
      drops: [],
      newCell,
      remainingHp,
      maxHp: effectiveMaxHp,
      soundPitch: wallDef.soundPitch,
    };
  }

  // Case 2: No wall, but breakable prop/station/chest/bridge/automation overlay
  if (overlayId !== OverlayId.None && overlayId !== OverlayId.CorePedestal) {
    const overlayDef = getOverlayDef(overlayId);
    if (overlayDef?.isBoulder) {
      return {
        hit: true,
        effectiveDamage: 0,
        destroyed: false,
        resisted: true,
        xpGained: 0,
        drops: [],
        newCell: cell,
        remainingHp: 1800,
        maxHp: 1800,
        soundPitch: 1.55,
      };
    }
    if (overlayDef) {
      const overlayMaxHp = getOverlayMaxHp(overlayId);
      const eff = Math.max(1, Math.floor(miningDamage));
      if (overlayMaxHp > 1) {
        const existing = damageMap.get(key);
        const prevHp =
          existing && existing.maxHp === overlayMaxHp ? existing.currentHp : overlayMaxHp;
        const remainingHp = Math.max(0, prevHp - eff);
        if (remainingHp > 0) {
          damageMap.set(key, {
            tx,
            ty,
            currentHp: remainingHp,
            maxHp: overlayMaxHp,
            lastHitTime: nowSec,
          });
          const stage = computeDamageStage(remainingHp, overlayMaxHp);
          return {
            hit: true,
            effectiveDamage: eff,
            destroyed: false,
            resisted: false,
            xpGained: 0,
            drops: [],
            newCell: setCellDamageStage(cell, stage),
            remainingHp,
            maxHp: overlayMaxHp,
            soundPitch: 1.05,
          };
        }
        damageMap.delete(key);
      }
      const drops = overlayDef.dropItemId ? [{ itemId: overlayDef.dropItemId, count: 1 }] : [];
      const clearedFlags = ((cell >>> 28) & 0x0f) & ~CELL_FLAG_PLAYER_PLACED;
      const newCell = packCell(groundId, WallId.None, OverlayId.None, 0, clearedFlags);
      return {
        hit: true,
        effectiveDamage: eff,
        destroyed: true,
        resisted: false,
        xpGained: 0,
        drops,
        newCell,
        remainingHp: 0,
        maxHp: overlayMaxHp,
        soundPitch: 1.15,
      };
    }
  }

  return {
    hit: false,
    effectiveDamage: 0,
    destroyed: false,
    resisted: false,
    xpGained: 0,
    drops: [],
    newCell: cell,
    remainingHp: 0,
    maxHp: 0,
    soundPitch: 1,
  };
}

/**
 * Section 5.1: Walls recover to full HP 5.0 seconds after their last hit.
 * Returns list of healed tile coordinates so the chunk mesh can clear crack decals.
 */
export function tickWallRegeneration(
  damageMap: Map<string, ActiveWallDamage>,
  nowSec: number,
  regenDelaySec = MINING_CONFIG.wallRegenDelaySec,
): { tx: number; ty: number }[] {
  const healed: { tx: number; ty: number }[] = [];
  for (const [key, entry] of damageMap.entries()) {
    if (nowSec - entry.lastHitTime >= regenDelaySec) {
      healed.push({ tx: entry.tx, ty: entry.ty });
      damageMap.delete(key);
    }
  }
  return healed;
}

export interface PlacementResult {
  placed: boolean;
  newCell: number;
  kind: 'none' | 'ground' | 'wall' | 'bridge' | 'prop' | 'station' | 'chest' | 'automation';
  reason?: string;
}

/**
 * Returns true if standing on `cell` inflicts lava hazard damage (lava ground without a bridge overlay).
 */
export function isLavaHazardCell(cell: number): boolean {
  if (cell === 0) return false;
  const groundDef = getGroundDef(getGroundId(cell));
  if (!groundDef.isLava) return false;
  const ovId = getOverlayId(cell);
  if (ovId !== OverlayId.None && getOverlayDef(ovId)?.isBridge) {
    return false;
  }
  return true;
}

/**
 * Exact dual placement rules from Section 5.1 + Phase 2 stations & chests:
 * 1. Block item on Void/Chasm (or water fill) -> forms Ground
 * 2. Block item on existing Ground (no wall, player not overlapping, not Lava) -> builds Wall
 * 3. Bridge item on Chasm, Water, or Lava -> places Bridge overlay without erasing underlying ground
 * 4. Light/Prop/Station/Chest item on walkable Ground -> places Overlay
 */
export function tryPlaceItemAt(
  cell: number,
  itemId: string,
  isPlayerStandingOnTile: boolean,
): PlacementResult {
  const item = getItemDef(itemId);
  if (!item) return { placed: false, newCell: cell, kind: 'none' };

  const groundId = getGroundId(cell);
  const wallId = getWallId(cell);
  const overlayId = getOverlayId(cell);
  const flags = (cell >>> 28) & 0x0f;
  const groundDef = getGroundDef(groundId);

  const placedFlags = flags | CELL_FLAG_PLAYER_PLACED;
  const groundFlags = flags & ~CELL_FLAG_PLAYER_PLACED;

  // Bridge placement: allowed on Void/Chasm, Water, or Lava; preserves underlying groundId
  if (item.category === 'bridge' && item.placeOverlayId) {
    if (
      wallId === WallId.None &&
      overlayId === OverlayId.None &&
      (groundDef.isChasm || groundDef.isWater || groundDef.isLava)
    ) {
      return {
        placed: true,
        newCell: packCell(groundId, WallId.None, item.placeOverlayId, 0, placedFlags),
        kind: 'bridge',
      };
    }
    return { placed: false, newCell: cell, kind: 'none', reason: '渓谷・水上・溶岩上に設置できます' };
  }

  // Station or Chest placement
  if ((item.category === 'station' || item.category === 'chest') && item.placeOverlayId) {
    if (wallId === WallId.None && overlayId === OverlayId.None && groundDef.walkable) {
      if (isPlayerStandingOnTile) {
        return { placed: false, newCell: cell, kind: 'none', reason: '自分の足元には設置できません' };
      }
      return {
        placed: true,
        newCell: packCell(groundId, WallId.None, item.placeOverlayId, 0, placedFlags),
        kind: item.category === 'chest' ? 'chest' : 'station',
      };
    }
    return { placed: false, newCell: cell, kind: 'none', reason: '空いている床に設置できます' };
  }

  // Phase 4 Automation device placement
  if (item.category === 'automation' && item.placeOverlayId) {
    const ovDef = getOverlayDef(item.placeOverlayId);
    const validGround =
      item.placeOverlayId === OverlayId.FishTrap
        ? groundDef.walkable || Boolean(groundDef.isWater)
        : groundDef.walkable;
    if (wallId === WallId.None && overlayId === OverlayId.None && validGround) {
      if (ovDef?.blocksMovement && isPlayerStandingOnTile) {
        return { placed: false, newCell: cell, kind: 'none', reason: '自分の足元には設置できません' };
      }
      return {
        placed: true,
        newCell: packCell(groundId, WallId.None, item.placeOverlayId, 0, placedFlags),
        kind: 'automation',
      };
    }
    return {
      placed: false,
      newCell: cell,
      kind: 'none',
      reason: item.placeOverlayId === OverlayId.FishTrap ? '床または水上に設置できます' : '空いている床に設置できます',
    };
  }

  // Light / Prop / Ranch facility placement (Torch, Glow Mushroom, Feeding Trough, Hardened Sap)
  if (
    (item.category === 'light' || item.category === 'consumable' || item.category === 'ranch') &&
    item.placeOverlayId
  ) {
    const ovDef = getOverlayDef(item.placeOverlayId);
    if (wallId === WallId.None && overlayId === OverlayId.None && groundDef.walkable) {
      if (ovDef?.blocksMovement && isPlayerStandingOnTile) {
        return { placed: false, newCell: cell, kind: 'none', reason: '自分の足元には設置できません' };
      }
      return {
        placed: true,
        newCell: packCell(groundId, WallId.None, item.placeOverlayId, 0, placedFlags),
        kind: 'prop',
      };
    }
    return { placed: false, newCell: cell, kind: 'none', reason: '空いている床に設置できます' };
  }

  // Dual Block Placement Rule
  if (item.category === 'block' && item.placeGroundId !== undefined && item.placeWallId !== undefined) {
    if (wallId !== WallId.None || overlayId !== OverlayId.None) {
      return { placed: false, newCell: cell, kind: 'none', reason: '既に障害物があります' };
    }
    if (groundId === GroundId.Void || groundId === GroundId.Water) {
      return {
        placed: true,
        newCell: packCell(item.placeGroundId, WallId.None, OverlayId.None, 0, groundFlags),
        kind: 'ground',
      };
    }
    if (groundDef.isLava) {
      return {
        placed: false,
        newCell: cell,
        kind: 'none',
        reason: '溶岩の上には壁を置けません（橋を使用してください）',
      };
    }
    if (groundDef.walkable) {
      if (isPlayerStandingOnTile) {
        return { placed: false, newCell: cell, kind: 'none', reason: '自分の足元には壁を置けません' };
      }
      return {
        placed: true,
        newCell: packCell(groundId, item.placeWallId, OverlayId.None, 0, placedFlags),
        kind: 'wall',
      };
    }
  }

  return { placed: false, newCell: cell, kind: 'none' };
}
