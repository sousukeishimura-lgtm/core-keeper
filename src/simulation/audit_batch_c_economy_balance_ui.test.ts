import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_CATTLE_SPECIES,
  ALL_RECIPES,
  ITEM_DEFS,
  MINING_CONFIG,
  getWallDef,
} from '../data/registry';
import { MERCHANT_CATALOG } from './MerchantSystem';
import { canCattleEatItem } from './CattleSystem';
import { stampRuinRoomIntoChunkCells } from './RuinTreasureSystem';
import { evaluateBeginnerGuide } from './BeginnerGuide';
import { sanitizeActiveFoodBuff } from '../../shared/protocol';
import {
  CHUNK_SIZE,
  GroundId,
  OverlayId,
  WallId,
  isCellExplored,
  localIndex,
  packCell,
  setCellExplored,
} from '../types/world';
import type { HudSnapshot } from '../types/entity';

const ROOT = process.cwd();

test('[C-1] Economy, cattle produce/feed, ranged bows, and crimson_blade are balanced and valid', () => {
  const bugOffer = MERCHANT_CATALOG.find((o) => o.id === 'bug_pack');
  assert.ok(bugOffer && bugOffer.costCoins >= 220, 'bug_pack should cost at least 220 coins');

  const moth = ALL_CATTLE_SPECIES.find((s) => s.id === 'moth_prism');
  assert.ok(moth, 'moth_prism should exist');
  assert.equal(moth.produceItemId, 'golden_mushroom');

  // cave_berry_seed is craftable into cave_berry and edible by moomoo_cavern & bambuck_wool
  const berryRecipe = ALL_RECIPES.find((r) => r.id === 'wb1_cultivate_berry');
  assert.ok(berryRecipe && berryRecipe.outputItemId === 'cave_berry');
  assert.equal(canCattleEatItem('moomoo_cavern', 'cave_berry_seed'), true);
  assert.equal(canCattleEatItem('bambuck_wool', 'cave_berry_seed'), true);

  // 4 new weapons exist with unique iconTiles 197..200 and recipes
  const expected: Array<[string, number, 'ranged' | 'melee']> = [
    ['copper_bow', 197, 'ranged'],
    ['crimson_blade', 198, 'melee'],
    ['crimson_bow', 199, 'ranged'],
    ['solar_bow', 200, 'ranged'],
  ];
  for (const [id, iconTile, dmgType] of expected) {
    const def = ITEM_DEFS.get(id);
    assert.ok(def, `Missing item ${id}`);
    assert.equal(def.iconTile, iconTile);
    assert.equal(def.damageType, dmgType);
    assert.ok(
      ALL_RECIPES.some((r) => r.outputItemId === id),
      `Missing recipe for ${id}`,
    );
  }
});

test('[C-2] Outer-biome mining curve and xpMinEffectiveDamage are tuned cleanly', () => {
  assert.equal(MINING_CONFIG.xpMinEffectiveDamage, 4);
  assert.equal(ITEM_DEFS.get('azure_pickaxe')?.miningDamage, 122);
  assert.equal(ITEM_DEFS.get('stardust_pickaxe')?.miningDamage, 154);
  assert.equal(ITEM_DEFS.get('solar_pickaxe')?.miningDamage, 196);
  assert.equal(getWallDef(WallId.Desert)?.maxHp, 260);
  assert.equal(getWallDef(WallId.Crystal)?.maxHp, 320);
  assert.equal(getWallDef(WallId.Fossil)?.maxHp, 400);
});

test('[C-3] Ruin stamping preserves explored flag and sanitizeActiveFoodBuff strips BiDi', () => {
  const cells = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
  const centerIdx = localIndex(10, 10);
  cells[centerIdx] = setCellExplored(packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None));

  stampRuinRoomIntoChunkCells(cells, {
    cx: 0,
    cy: 0,
    centerTx: 10,
    centerTy: 10,
    halfSize: 2,
    biomeId: 'primordial_dirt',
    groundId: GroundId.Sanctuary,
    wallId: WallId.Stone,
  });

  assert.equal(isCellExplored(cells[centerIdx]), true, 'explored flag should be preserved');

  const buff = sanitizeActiveFoodBuff({
    dishName: '特製\u202Eシチュー\u2066',
    quality: 'rare',
    remainingSec: 120,
    maxDurationSec: 120,
    buffs: { damagePct: 0.25 },
  });
  assert.ok(buff);
  assert.equal(buff.dishName, '特製シチュー');
});

test('[C-4] Online BeginnerGuide filters local-only steps and NetClient uses monotonic heartbeat', () => {
  const baseHud = {
    playMode: 'online',
    tilesMined: 0,
    blocksPlaced: 0,
    craftStationTier: 0,
    armorTotal: 0,
    attackTotal: 6,
    enemiesDefeated: 0,
    socketedCores: [],
    greatBarrierUnlocked: false,
    cookingCodex: [],
    hotbar: [],
    inventory: [],
    pouches: { ore: { slots: [] }, seed: { slots: [] }, fish: { slots: [] }, boss: { slots: [] } },
    loadouts: [{}, {}, {}],
    skills: {},
    automationSummary: { totalDevices: 0, activeDrillCount: 0 },
    cattle: [],
  } as unknown as HudSnapshot;

  const onlineGuide = evaluateBeginnerGuide(baseHud);
  const ids = new Set(onlineGuide.steps.map((s) => s.id));
  assert.equal(ids.has('cook_food'), false);
  assert.equal(ids.has('automation_factory'), false);
  assert.equal(ids.has('phase5_ranch'), false);
  assert.equal(onlineGuide.steps[0]?.order, 1);

  const netSrc = fs.readFileSync(path.join(ROOT, 'src/net/NetClient.ts'), 'utf8');
  assert.match(netSrc, /monotonicNow\(\)/, 'NetClient should use monotonicNow() for heartbeat');

  const chatSrc = fs.readFileSync(path.join(ROOT, 'src/ui/ChatBox.tsx'), 'utf8');
  assert.match(chatSrc, /isTouchActive/, 'ChatBox should adjust layout for touch mode');

  const engineSrc = fs.readFileSync(path.join(ROOT, 'src/engine/GameEngine.ts'), 'utf8');
  assert.match(engineSrc, /stripControlAndBidi\(label\)/, 'renameChest should strip BiDi');
});
