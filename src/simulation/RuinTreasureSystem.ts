import { getItemDef } from '../data/registry';
import { InventorySlot } from '../types/item';
import {
  BiomeId,
  CHUNK_SIZE,
  OverlayId,
  WallId,
  localIndex,
  packCell,
} from '../types/world';
import { createInventorySlot } from './InventorySystem';
import { type RuinRoomPlacement, hash2D } from './WorldGenerator';

/**
 * Stamps a deterministic 5x5 ancient ruin treasure room (floor, walls, 4 cardinal
 * doorways, 2 torches, and center chest) directly into a chunk's Uint32Array cells.
 */
export function stampRuinRoomIntoChunkCells(
  cells: Uint32Array,
  ruinRoom: RuinRoomPlacement,
): boolean {
  const baseTx = ruinRoom.cx * CHUNK_SIZE;
  const baseTy = ruinRoom.cy * CHUNK_SIZE;
  for (let rdy = -ruinRoom.halfSize; rdy <= ruinRoom.halfSize; rdy++) {
    for (let rdx = -ruinRoom.halfSize; rdx <= ruinRoom.halfSize; rdx++) {
      const lx = ruinRoom.centerTx + rdx - baseTx;
      const ly = ruinRoom.centerTy + rdy - baseTy;
      if (lx < 0 || lx >= CHUNK_SIZE || ly < 0 || ly >= CHUNK_SIZE) continue;
      const idx = localIndex(lx, ly);
      const prevFlags = (cells[idx] >>> 28) & 0x01;
      const isBorder = Math.abs(rdx) === ruinRoom.halfSize || Math.abs(rdy) === ruinRoom.halfSize;
      if (isBorder) {
        const isDoorway = rdx === 0 || rdy === 0;
        cells[idx] = packCell(
          ruinRoom.groundId,
          isDoorway ? WallId.None : ruinRoom.wallId,
          OverlayId.None,
          0,
          prevFlags,
        );
      } else {
        let ov = OverlayId.None;
        if (rdx === 0 && rdy === 0) ov = OverlayId.WoodenChest;
        else if ((rdx === -1 && rdy === -1) || (rdx === 1 && rdy === 1)) ov = OverlayId.Torch;
        cells[idx] = packCell(ruinRoom.groundId, WallId.None, ov, 0, prevFlags);
      }
    }
  }
  return true;
}

function pickInt(
  tx: number,
  ty: number,
  seed: number,
  salt: number,
  min: number,
  max: number,
): number {
  const span = Math.max(1, max - min + 1);
  return min + Math.floor(hash2D(tx, ty, seed + salt) * span);
}

function pushValidSlot(out: InventorySlot[], itemId: string, count: number): void {
  if (count <= 0) return;
  if (!getItemDef(itemId)) return;
  out.push(createInventorySlot(itemId, count));
}

/**
 * Deterministically rolls treasure chest loot for a biome ruin room.
 * Scales across Arc 1, Arc 2-3, and Arc 4-5 biomes using only valid items.json IDs.
 */
export function rollRuinChestLoot(
  biomeId: BiomeId,
  tx: number,
  ty: number,
  seed: number,
): InventorySlot[] {
  const loot: InventorySlot[] = [];

  if (biomeId === 'primordial_dirt' || biomeId === 'red_clay' || biomeId === 'ancient_stone') {
    pushValidSlot(loot, 'ancient_coin', pickInt(tx, ty, seed, 31013, 30, 60));
    const ingotId =
      biomeId === 'primordial_dirt'
        ? 'copper_ingot'
        : biomeId === 'red_clay'
          ? 'tin_ingot'
          : 'iron_ingot';
    pushValidSlot(loot, ingotId, pickInt(tx, ty, seed, 31033, 3, 6));
    pushValidSlot(loot, 'torch', pickInt(tx, ty, seed, 31051, 8, 14));
    pushValidSlot(loot, 'slime_potion', pickInt(tx, ty, seed, 31069, 1, 2));
    pushValidSlot(loot, 'bomb_basic', pickInt(tx, ty, seed, 31081, 1, 2));
    if (biomeId === 'red_clay') {
      pushValidSlot(loot, 'live_bug', pickInt(tx, ty, seed, 31091, 2, 4));
    } else {
      pushValidSlot(loot, 'cave_berry_seed', pickInt(tx, ty, seed, 31121, 2, 4));
    }
    return loot;
  }

  if (biomeId === 'jade_forest' || biomeId === 'sunken_sea' || biomeId === 'scorching_desert') {
    pushValidSlot(loot, 'ancient_coin', pickInt(tx, ty, seed, 31219, 65, 110));
    const ingotId =
      biomeId === 'jade_forest'
        ? 'crimson_ingot'
        : biomeId === 'sunken_sea'
          ? 'azure_ingot'
          : 'gold_ingot';
    pushValidSlot(loot, ingotId, pickInt(tx, ty, seed, 31231, 4, 8));
    pushValidSlot(loot, 'ancient_gem', pickInt(tx, ty, seed, 31247, 1, 2));
    const treatId =
      biomeId === 'jade_forest'
        ? 'golden_berry'
        : biomeId === 'sunken_sea'
          ? 'abyssal_fish'
          : 'golden_mushroom';
    pushValidSlot(loot, treatId, pickInt(tx, ty, seed, 31259, 1, 2));
    pushValidSlot(loot, 'slime_potion', pickInt(tx, ty, seed, 31271, 2, 3));
    return loot;
  }

  // Arc 4-5 outer frontier biomes
  pushValidSlot(loot, 'ancient_coin', pickInt(tx, ty, seed, 31307, 110, 180));
  const ingotId =
    biomeId === 'starlight_frontier'
      ? 'stardust_ingot'
      : biomeId === 'fossil_passage'
        ? 'solar_ingot'
        : 'void_ingot';
  pushValidSlot(loot, ingotId, pickInt(tx, ty, seed, 31319, 4, 8));
  pushValidSlot(loot, 'ancient_gem', pickInt(tx, ty, seed, 31333, 2, 3));
  const relicFood = hash2D(tx, ty, seed + 31357) < 0.5 ? 'amber_larva' : 'abyssal_heart_fruit';
  pushValidSlot(loot, relicFood, 1);
  pushValidSlot(loot, 'bomb_basic', pickInt(tx, ty, seed, 31379, 3, 5));
  return loot;
}
