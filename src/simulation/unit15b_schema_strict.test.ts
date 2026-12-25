import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sanitizeNickname } from '../../shared/protocol';
import { createAbyssalServer } from '../../server/server';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import {
  ALL_BOSSES,
  ALL_CATTLE_SPECIES,
  ALL_ITEMS,
  ALL_RECIPES,
  ALL_SKILLS,
  AUTOMATION_CONFIG,
  BIOMES,
  BIOME_BY_ID,
  GROUND_DEFS,
  ITEM_DEFS,
  OVERLAY_DEFS,
  PHASE5_KIT_ITEMS,
  SKILL_CONFIG,
  WALL_DEFS,
  createStarterHotbar,
  createStarterInventory,
} from '../data/registry';
import { overlayToDeviceKind } from './AutomationSystem';
import { addCookedDishToPlayerDetailed } from './InventorySystem';
import { hash2D } from './WorldGenerator';
import { GroundId, OverlayId, WallId } from '../types/world';

function assertFiniteNumbersRecursively(value: unknown, label: string): void {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${label} must be finite, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertFiniteNumbersRecursively(value[i], `${label}[${i}]`);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertFiniteNumbersRecursively(v, `${label}.${k}`);
    }
  }
}

function assertUniqueStrings(values: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const v of values) {
    assert.equal(typeof v, 'string', `${label} entry must be string`);
    assert.ok(v.trim().length > 0, `${label} entry must be non-empty`);
    assert.equal(seen.has(v), false, `Duplicate ${label}: ${v}`);
    seen.add(v);
  }
}

function assertUniqueNumbers(values: readonly number[], label: string): void {
  const seen = new Set<number>();
  for (const v of values) {
    assert.ok(Number.isInteger(v) && v >= 0, `${label} entry must be non-negative int, got ${v}`);
    assert.equal(seen.has(v), false, `Duplicate ${label}: ${v}`);
    seen.add(v);
  }
}

test('[P6-02] all 8 master JSON files under src/data have valid structure, unique IDs, and finite numbers', () => {
  const dataDir = path.resolve(process.cwd(), 'src/data');
  const jsonFiles = fs
    .readdirSync(dataDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  assert.deepEqual(jsonFiles, [
    'automation.json',
    'biomes.json',
    'bosses.json',
    'cattle.json',
    'items.json',
    'recipes.json',
    'skills.json',
    'tiles.json',
  ]);

  const parsedByFile = new Map<string, unknown>();
  for (const file of jsonFiles) {
    const raw = fs.readFileSync(path.join(dataDir, file), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    assert.ok(parsed && typeof parsed === 'object', `${file} must parse to an object`);
    assertFiniteNumbersRecursively(parsed, file);
    parsedByFile.set(file, parsed);
  }

  // Unique IDs / numeric keys across all collections
  const tiles = parsedByFile.get('tiles.json') as {
    grounds: Array<{ id: number; key: string; name: string }>;
    walls: Array<{ id: number; key: string; name: string; maxHp: number; miningResistance: number }>;
    overlays: Array<{ id: number; key: string; name: string }>;
  };
  assertUniqueNumbers(tiles.grounds.map((g) => g.id), 'ground.id');
  assertUniqueStrings(tiles.grounds.map((g) => g.key), 'ground.key');
  assertUniqueNumbers(tiles.walls.map((w) => w.id), 'wall.id');
  assertUniqueStrings(tiles.walls.map((w) => w.key), 'wall.key');
  assertUniqueNumbers(tiles.overlays.map((o) => o.id), 'overlay.id');
  assertUniqueStrings(tiles.overlays.map((o) => o.key), 'overlay.key');
  for (const w of tiles.walls) {
    assert.ok(w.maxHp >= 0 && w.miningResistance >= 0, `Invalid wall stats on ${w.key}`);
  }

  assertUniqueStrings(BIOMES.map((b) => b.id), 'biome.id');
  for (const b of BIOMES) {
    assert.ok(b.minRadius >= 0 && b.maxRadius >= b.minRadius, `Invalid radius range on ${b.id}`);
    assert.ok(b.oreChance >= 0 && b.oreChance <= 1, `Invalid oreChance on ${b.id}`);
    assert.ok(b.wallDensity >= 0 && b.wallDensity <= 1, `Invalid wallDensity on ${b.id}`);
  }

  assertUniqueStrings(ALL_ITEMS.map((i) => i.id), 'item.id');
  for (const item of ALL_ITEMS) {
    assert.ok(item.name.trim().length > 0, `Empty name on item ${item.id}`);
    assert.ok(item.maxStack >= 1, `maxStack must be >= 1 on ${item.id}`);
    if (item.blockReduction !== undefined) {
      assert.ok(item.blockReduction >= 0 && item.blockReduction <= 1, `Invalid blockReduction on ${item.id}`);
    }
    if (item.bombDamage !== undefined) {
      assert.ok(item.bombDamage > 0, `bombDamage must be > 0 on ${item.id}`);
    }
  }

  assertUniqueStrings(ALL_RECIPES.map((r) => r.id), 'recipe.id');
  for (const recipe of ALL_RECIPES) {
    assert.ok(recipe.outputCount >= 1, `outputCount must be >= 1 on ${recipe.id}`);
    assert.ok(recipe.ingredients.length >= 1, `Recipe ${recipe.id} must have >= 1 ingredient`);
    for (const ing of recipe.ingredients) {
      assert.ok(ing.count >= 1, `Ingredient count must be >= 1 on ${recipe.id}`);
    }
  }

  const bossesRaw = parsedByFile.get('bosses.json') as {
    enemies: Array<{ id: string; maxHp: number; damage: number; speed: number; radius: number }>;
  };
  assertUniqueStrings(bossesRaw.enemies.map((e) => e.id), 'enemy.id');
  for (const enemy of bossesRaw.enemies) {
    assert.ok(enemy.maxHp > 0 && enemy.damage >= 0 && enemy.speed >= 0 && enemy.radius > 0);
  }

  assertUniqueStrings(ALL_CATTLE_SPECIES.map((s) => s.id), 'cattle.id');
  for (const species of ALL_CATTLE_SPECIES) {
    assert.ok(species.produceCount >= 1);
    assert.ok(species.rareMutationChance >= 0 && species.rareMutationChance <= 1);
  }

  assertUniqueStrings(ALL_SKILLS.map((s) => s.id), 'skill.id');
  for (const skill of ALL_SKILLS) {
    assertUniqueStrings(skill.talents.map((t) => t.id), `${skill.id}.talent.id`);
  }

  assert.ok(AUTOMATION_CONFIG.logistics.fishTrapPool.length >= 1);
  for (const entry of AUTOMATION_CONFIG.logistics.fishTrapPool) {
    assert.ok(entry.weight > 0, `fishTrapPool weight must be > 0 for ${entry.itemId}`);
  }
});

test('[P6-02] cross-references across all master JSONs, starter slots, and PHASE5_KIT_ITEMS are valid', () => {
  // recipes -> items
  for (const recipe of ALL_RECIPES) {
    assert.ok(ITEM_DEFS.has(recipe.outputItemId), `Missing recipe output item: ${recipe.outputItemId}`);
    for (const ing of recipe.ingredients) {
      assert.ok(ITEM_DEFS.has(ing.itemId), `Missing recipe ingredient: ${ing.itemId} in ${recipe.id}`);
    }
  }

  // tiles -> items / grounds
  for (const wall of WALL_DEFS.values()) {
    if (wall.dropItemId !== null) {
      assert.ok(ITEM_DEFS.has(wall.dropItemId), `Missing wall dropItemId: ${wall.dropItemId}`);
    }
    assert.ok(GROUND_DEFS.has(wall.placeGroundId as GroundId), `Missing wall placeGroundId: ${wall.placeGroundId}`);
  }
  for (const overlay of OVERLAY_DEFS.values()) {
    if (overlay.dropItemId !== null) {
      assert.ok(ITEM_DEFS.has(overlay.dropItemId), `Missing overlay dropItemId: ${overlay.dropItemId}`);
    }
  }

  // items -> items / walls / grounds / overlays
  for (const item of ALL_ITEMS) {
    if (item.reinforceMaterialId) {
      assert.ok(
        ITEM_DEFS.has(item.reinforceMaterialId),
        `Missing reinforceMaterialId ${item.reinforceMaterialId} on ${item.id}`,
      );
    }
    if (item.placeWallId !== undefined) {
      assert.ok(WALL_DEFS.has(item.placeWallId as WallId), `Missing placeWallId on ${item.id}`);
    }
    if (item.placeGroundId !== undefined) {
      assert.ok(GROUND_DEFS.has(item.placeGroundId as GroundId), `Missing placeGroundId on ${item.id}`);
    }
    if (item.placeOverlayId !== undefined) {
      assert.ok(
        OVERLAY_DEFS.has(item.placeOverlayId as OverlayId),
        `Missing placeOverlayId on ${item.id}`,
      );
    }
  }

  // biomes -> grounds / walls / overlays
  for (const biome of BIOMES) {
    assert.ok(GROUND_DEFS.has(biome.groundId as GroundId), `Invalid groundId on biome ${biome.id}`);
    assert.ok(WALL_DEFS.has(biome.wallId as WallId), `Invalid wallId on biome ${biome.id}`);
    assert.ok(
      OVERLAY_DEFS.has(biome.primaryOreId as OverlayId),
      `Invalid primaryOreId on biome ${biome.id}`,
    );
    assert.ok(
      OVERLAY_DEFS.has(biome.secondaryOreId as OverlayId),
      `Invalid secondaryOreId on biome ${biome.id}`,
    );
  }

  // bosses -> biomes / items / soulDescription / spawnAnchor
  const bossesRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/data/bosses.json'), 'utf8'),
  ) as {
    enemies: Array<{
      id: string;
      biomeId: string;
      drops: Array<{ itemId: string; chance: number; min: number; max: number }>;
    }>;
  };
  for (const enemy of bossesRaw.enemies) {
    assert.ok(BIOME_BY_ID.has(enemy.biomeId as never), `Invalid biomeId ${enemy.biomeId} on ${enemy.id}`);
    for (const drop of enemy.drops) {
      assert.ok(ITEM_DEFS.has(drop.itemId), `Missing drop itemId ${drop.itemId} on ${enemy.id}`);
      assert.ok(drop.chance >= 0 && drop.chance <= 1 && drop.min >= 1 && drop.max >= drop.min);
    }
  }
  assert.equal(ALL_BOSSES.length, 20);
  for (const boss of ALL_BOSSES) {
    assert.ok(boss.soulDescription && boss.soulDescription.trim().length > 0, `Empty soulDescription on ${boss.id}`);
    assert.ok(
      boss.spawnAnchor &&
        Number.isFinite(boss.spawnAnchor.x) &&
        Number.isFinite(boss.spawnAnchor.y),
      `Missing spawnAnchor on ${boss.id}`,
    );
  }

  // cattle -> biomes / items
  for (const species of ALL_CATTLE_SPECIES) {
    assert.ok(BIOME_BY_ID.has(species.biomeId as never), `Invalid biomeId on cattle ${species.id}`);
    assert.ok(ITEM_DEFS.has(species.produceItemId), `Missing produceItemId on cattle ${species.id}`);
    for (const feedId of species.acceptedFeedIds) {
      assert.ok(ITEM_DEFS.has(feedId), `Missing acceptedFeedId ${feedId} on cattle ${species.id}`);
    }
  }

  // automation -> items / boulder overlays
  for (const entry of AUTOMATION_CONFIG.logistics.fishTrapPool) {
    assert.ok(ITEM_DEFS.has(entry.itemId), `Missing fishTrapPool itemId: ${entry.itemId}`);
  }
  for (const [overlayKey, oreId] of Object.entries(AUTOMATION_CONFIG.boulderOreMap)) {
    const ov = OVERLAY_DEFS.get(Number(overlayKey) as OverlayId);
    assert.ok(ov && ov.isBoulder, `boulderOreMap key ${overlayKey} must refer to a boulder overlay`);
    assert.ok(ITEM_DEFS.has(oreId), `boulderOreMap ore ${oreId} missing in ITEM_DEFS`);
  }
  for (const [oreId, ingotId] of Object.entries(AUTOMATION_CONFIG.oreToIngot)) {
    assert.ok(ITEM_DEFS.has(oreId), `oreToIngot key ${oreId} missing in ITEM_DEFS`);
    assert.ok(ITEM_DEFS.has(ingotId), `oreToIngot value ${ingotId} missing in ITEM_DEFS`);
  }

  // skills talent capacity
  for (const skill of ALL_SKILLS) {
    const totalCap = skill.talents.reduce((sum, t) => sum + t.maxRank, 0);
    assert.ok(
      totalCap >= SKILL_CONFIG.maxTalentPointsPerSkill,
      `Skill ${skill.id} talent capacity ${totalCap} < ${SKILL_CONFIG.maxTalentPointsPerSkill}`,
    );
  }

  // PHASE5_KIT_ITEMS & starter slots
  for (const kit of PHASE5_KIT_ITEMS) {
    assert.ok(ITEM_DEFS.has(kit.itemId), `Missing PHASE5_KIT_ITEMS id: ${kit.itemId}`);
    assert.ok(Number.isFinite(kit.count) && kit.count > 0);
  }
  for (const slot of [...createStarterHotbar(), ...createStarterInventory()]) {
    if (!slot) continue;
    assert.ok(ITEM_DEFS.has(slot.itemId), `Missing starter slot itemId: ${slot.itemId}`);
    assert.ok(Number.isFinite(slot.count) && slot.count > 0);
  }
});

test('[P6-02] tsconfig is split into base/client/server with strict: true and wired into scripts.lint', () => {
  const rootDir = process.cwd();
  const readJson = (file: string) =>
    JSON.parse(fs.readFileSync(path.join(rootDir, file), 'utf8')) as {
      extends?: string;
      compilerOptions?: Record<string, unknown>;
      include?: string[];
      exclude?: string[];
    };

  for (const file of [
    'tsconfig.base.json',
    'tsconfig.client.json',
    'tsconfig.server.json',
    'tsconfig.json',
  ]) {
    assert.equal(fs.existsSync(path.join(rootDir, file)), true, `${file} must exist`);
  }

  const baseCfg = readJson('tsconfig.base.json');
  const clientCfg = readJson('tsconfig.client.json');
  const serverCfg = readJson('tsconfig.server.json');
  const rootCfg = readJson('tsconfig.json');

  assert.equal(baseCfg.compilerOptions?.strict, true);
  assert.equal(clientCfg.extends, './tsconfig.base.json');
  assert.equal(serverCfg.extends, './tsconfig.base.json');
  assert.equal(rootCfg.extends, './tsconfig.base.json');
  assert.ok(clientCfg.exclude?.includes('src/simulation/*.test.ts'));
  assert.ok(serverCfg.include?.includes('server/**/*.ts'));
  assert.ok(serverCfg.include?.includes('shared/**/*.ts'));
  assert.ok(serverCfg.include?.includes('scripts/**/*.ts'));

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  assert.ok(pkg.scripts?.lint?.includes('tsc -p tsconfig.client.json --noEmit'));
  assert.ok(pkg.scripts?.lint?.includes('tsc -p tsconfig.server.json --noEmit'));
  assert.ok(pkg.scripts?.dev);
  assert.ok(pkg.scripts?.start);
  assert.ok(pkg.scripts?.build);
  assert.ok(pkg.scripts?.test);
});

test('[P6-08] server starts cleanly without express.json and public APIs remain healthy after dead code cleanup', async () => {
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/server.ts'), 'utf8');
  assert.equal(serverSrc.includes('express.json('), false);

  assert.equal(overlayToDeviceKind(OverlayId.Conveyor), 'conveyor');
  assert.equal(typeof addCookedDishToPlayerDetailed, 'function');
  const h = hash2D(3, 5, 42);
  assert.ok(Number.isFinite(h) && h >= 0 && h < 1);
  assert.equal(sanitizeNickname('  Hero\u202e1  '), 'Hero1');
  assert.equal(typeof WorldSimulation, 'function');
  assert.equal(typeof WorldRepository, 'function');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit15b-srv-'));
  const dbPath = path.join(tmpDir, 'world.sqlite');
  let srv: Awaited<ReturnType<typeof createAbyssalServer>> | null = null;
  const prevDisable = process.env.DISABLE_FIRESTORE_SYNC;
  process.env.DISABLE_FIRESTORE_SYNC = 'true';
  try {
    srv = await createAbyssalServer({
      port: 0,
      dbPath,
      baseDataDir: tmpDir,
      attachVite: false,
      registerSignalHandlers: false,
    });
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, status: 'ok' });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), null);
  } finally {
    if (srv) await srv.shutdown();
    if (prevDisable === undefined) delete process.env.DISABLE_FIRESTORE_SYNC;
    else process.env.DISABLE_FIRESTORE_SYNC = prevDisable;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
