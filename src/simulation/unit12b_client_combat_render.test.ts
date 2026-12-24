import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  addLocalDroppedItem,
  buildEquipDurabilityKey,
  LOCAL_DROP_LIFETIME_SEC,
  pruneExpiredLocalDrops,
  pruneWallDamageForServerChunk,
} from '../engine/GameEngine.ts';
import {
  CombatController,
  computeBombThrowVector,
  LOCAL_PROJECTILE_MAX_COUNT,
} from '../engine/CombatController.ts';
import { AutomationSystem } from './AutomationSystem.ts';
import { buildRigAppearanceCacheKey } from '../renderer/SceneRenderer.ts';
import { OnlineCombatSystem } from '../../server/OnlineCombatSystem.ts';
import { computePlayerStats } from './InventorySystem.ts';
import { createInitialSkillsState } from './SurvivalSystem.ts';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator.ts';
import { GroundId, OverlayId, WallId, packCell } from '../types/world.ts';
import type { ActiveWallDamage } from '../types/world.ts';
import type { DroppedItem, EnemyInstance, PlayerState } from '../types/entity.ts';
import type { EquipmentLoadout } from '../types/item.ts';

function createEmptyLoadout(): EquipmentLoadout {
  return {
    helmet: null,
    chest: null,
    legs: null,
    offhand: null,
    ring1: null,
    ring2: null,
  };
}

function makeLocalPlayer(x = 5.5, y = 5.5): PlayerState {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    maxHp: 100,
    hunger: 100,
    maxHunger: 100,
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    invulnTimer: 0,
    swingTimer: 0,
    swingDuration: 0.25,
    blocking: false,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 100,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: Array.from({ length: 10 }, () => null),
    inventory: Array.from({ length: 30 }, () => null),
    skills: createInitialSkillsState(),
    activeFoodBuff: null,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    meleeLevel: 1,
    meleeXp: 0,
    cookingCodex: [],
  };
}

function makeCombatController(
  player: PlayerState,
  canEntityOccupy: (x: number, y: number, r: number) => boolean = () => true,
): CombatController {
  const floorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  return new CombatController({
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 10,
    getGreatBarrierUnlocked: () => false,
    getDefeatedBossIds: () => new Set(),
    getSocketedCoreIds: () => new Set(),
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => new Map(),
    getTile: () => floorCell,
    getLoadedTileFast: () => floorCell,
    setTile: () => {},
    canEntityOccupy,
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    spawnDrop: () => {},
    grantSkillXp: () => {},
    onPlayerDeath: () => {},
    onStateMutated: () => {},
    markMinimapDirty: () => {},
    showToast: () => {},
    emitHud: () => {},
    flushPendingChunksSync: () => {},
    audio: {
      playBossRoar: () => {},
      playWallBreak: () => {},
      playSwordSwing: () => {},
      playPlaceBlock: () => {},
      playShieldBlock: () => {},
      playPlayerHurt: () => {},
      playEnemyHit: () => {},
      playCoreAwaken: () => {},
    },
    renderer: {
      spawnParticles: () => {},
      addCameraTrauma: () => {},
      spawnSlashArc: () => {},
    },
  });
}

// ============================================================================
// [P3-14] Local drop stacking/cap/important protection + lifetime & projectile cap
// ============================================================================
test('[Unit 12b][P3-14] local drops merge, cap plain drops while protecting important drops, expire plain drops, and projectiles enforce cap', () => {
  const drops: DroppedItem[] = [];

  // 1. Same-tile plain drops merge
  addLocalDroppedItem(
    drops,
    { id: 1, itemId: 'dirt_block', count: 3, x: 2.5, y: 2.5, vx: 0, vy: 0, age: 10 },
    5,
    10,
  );
  addLocalDroppedItem(
    drops,
    { id: 2, itemId: 'dirt_block', count: 4, x: 2.6, y: 2.5, vx: 0, vy: 0, age: 0 },
    5,
    10,
  );
  assert.equal(drops.length, 1);
  assert.equal(drops[0].count, 7);
  assert.equal(drops[0].age, 0, 'merged drop refreshes age');

  // 2. Important drops (durability, reinforced, boss_core) are protected when plain cap overflows
  addLocalDroppedItem(
    drops,
    { id: 3, itemId: 'copper_sword', count: 1, x: 0, y: 0, vx: 0, vy: 0, age: 0, durability: 20, maxDurability: 100 },
    5,
    10,
  );
  addLocalDroppedItem(
    drops,
    { id: 4, itemId: 'core_slime', count: 1, x: 0.2, y: 0.2, vx: 0, vy: 0, age: 0 },
    5,
    10,
  );
  for (let i = 0; i < 8; i++) {
    addLocalDroppedItem(
      drops,
      { id: 10 + i, itemId: 'dirt_block', count: 1, x: 10 + i * 2, y: 0, vx: 0, vy: 0, age: 0 },
      5,
      10,
    );
  }
  assert.ok(drops.some((d) => d.id === 3), 'durable equipment drop must survive plain overflow');
  assert.ok(drops.some((d) => d.id === 4), 'boss_core drop must survive plain overflow');
  const plainCount = drops.filter((d) => d.itemId === 'dirt_block').length;
  assert.equal(plainCount, 5, 'plain drops capped at maxPlain=5');

  // 3. Lifetime pruning expires only plain drops, never important drops
  for (const d of drops) d.age = LOCAL_DROP_LIFETIME_SEC + 1;
  const removed = pruneExpiredLocalDrops(drops, 0);
  assert.equal(removed, 5);
  assert.equal(drops.length, 2, 'only the 2 important drops remain after lifetime prune');

  // 4. Projectile cap
  const combat = makeCombatController(makeLocalPlayer());
  for (let i = 0; i < LOCAL_PROJECTILE_MAX_COUNT + 25; i++) {
    combat.spawnProjectile(true, 0, 0, 5, 0, 10, 0.2, '#38bdf8');
  }
  assert.equal(combat.projectiles.length, LOCAL_PROJECTILE_MAX_COUNT);
});

// ============================================================================
// [P4-10] Batched power network evaluation (100 devices -> 1 eval)
// ============================================================================
test('[Unit 12b][P4-10] deferEval batches 100 device additions into a single evaluatePowerNetwork call', () => {
  const auto = new AutomationSystem();
  let evalCount = 0;
  const origEval = auto.evaluatePowerNetwork.bind(auto);
  auto.evaluatePowerNetwork = () => {
    evalCount++;
    origEval();
  };

  auto.addDevice(0, 0, 'generator', 1, true);
  for (let x = 1; x <= 99; x++) {
    auto.addDevice(x, 0, 'wire', 1, true);
  }
  assert.equal(evalCount, 0, 'deferEval=true must not evaluate per tile');
  auto.evaluatePowerNetwork();
  assert.equal(evalCount, 1, 'batch finishes with exactly 1 evaluatePowerNetwork call');
  assert.ok((auto.getDevice(1, 0)?.power ?? 0) > 0, 'wire adjacent to generator is powered after batch eval');
});

// ============================================================================
// [P4-13] idle/windup knockback, attack axis separation & post-move contact, zero-dist bomb throw
// ============================================================================
test('[Unit 12b][P4-13] CombatController applies knockback in idle/windup, separates attack axes + post-move hit, and throws zero-dist bombs along facing', () => {
  // 1. Zero-distance bomb throw falls back to normalized facing vector
  const vec = computeBombThrowVector(10, 10, 10, 10, -3, 4);
  assert.ok(Math.abs(vec.dirX - -0.6) < 1e-6);
  assert.ok(Math.abs(vec.dirY - 0.8) < 1e-6);
  assert.equal(vec.throwDist, 0.8);

  // 2. Idle enemy (out of aggro range) moves with knockback velocity
  const player = makeLocalPlayer(0, 0);
  const combat = makeCombatController(player);
  const idleEnemy: EnemyInstance = {
    uid: 1,
    defId: 'slime_ling',
    name: 'Slime',
    isBoss: false,
    policy: 'charger',
    x: 20,
    y: 0,
    homeX: 20,
    homeY: 0,
    vx: 10,
    vy: 0,
    hp: 30,
    maxHp: 30,
    damage: 10,
    armor: 0,
    speed: 2,
    radius: 0.4,
    state: 'idle',
    stateTimer: 0,
    cooldownTimer: 0,
    hitFlashTimer: 0,
    dyingTimer: 0,
    telegraphX: 0,
    telegraphY: 0,
    telegraphRadius: 0,
    orbitAngle: 0,
  };
  combat.enemies.push(idleEnemy);
  combat.stepEnemies(0.05);
  assert.ok(idleEnemy.x > 20.1, `idle enemy must move on knockback (x=${idleEnemy.x})`);

  // 3. Windup enemy moves with knockback velocity
  idleEnemy.x = 2;
  idleEnemy.y = 0;
  idleEnemy.vx = 10;
  idleEnemy.vy = 0;
  idleEnemy.state = 'windup';
  idleEnemy.stateTimer = 0.5;
  combat.stepEnemies(0.05);
  assert.ok(idleEnemy.x > 2.1, `windup enemy must move on knockback (x=${idleEnemy.x})`);

  // 4. Attack state slides along unblocked axis & deals contact damage in the same tick it arrives
  const player2 = makeLocalPlayer(2.0, 0.0);
  const wallBlockedY = (_x: number, y: number) => y < 0.2;
  const combat2 = makeCombatController(player2, wallBlockedY);
  const attacker: EnemyInstance = {
    ...idleEnemy,
    uid: 2,
    x: 0.5,
    y: 0.0,
    vx: 20,
    vy: 20, // Y is blocked by wall, X is open -> axis-separated move reaches player2 in this tick
    state: 'attack',
    stateTimer: 0.25,
    damage: 15,
  };
  combat2.enemies.push(attacker);
  combat2.stepEnemies(0.05);
  assert.ok(attacker.x > 1.4, `attack enemy must slide along open X axis (x=${attacker.x})`);
  assert.equal(attacker.y, 0.0, 'blocked Y axis stays clamped');
  assert.ok(player2.hp < 100, 'post-move contact damage must apply on the same tick without 1-tick lag');
});

// ============================================================================
// [P4-16] wallDamage chunk pruning & collision-free equip durability key
// ============================================================================
test('[Unit 12b][P4-16] pruneWallDamageForServerChunk clears target chunk only and buildEquipDurabilityKey avoids linear-sum collisions', () => {
  const wd = new Map<string, ActiveWallDamage>([
    ['0,0', { tx: 0, ty: 0, currentHp: 10, maxHp: 20, lastHitTime: 1 }],
    ['15,15', { tx: 15, ty: 15, currentHp: 10, maxHp: 20, lastHitTime: 1 }],
    ['16,0', { tx: 16, ty: 0, currentHp: 10, maxHp: 20, lastHitTime: 1 }], // chunk (1,0)
    ['-1,-1', { tx: -1, ty: -1, currentHp: 10, maxHp: 20, lastHitTime: 1 }], // chunk (-1,-1)
  ]);
  const removed0 = pruneWallDamageForServerChunk(wd, 0, 0);
  assert.equal(removed0, 2);
  assert.equal(wd.has('0,0'), false);
  assert.equal(wd.has('15,15'), false);
  assert.equal(wd.has('16,0'), true);
  assert.equal(wd.has('-1,-1'), true);

  const removedNeg = pruneWallDamageForServerChunk(wd, -1, -1);
  assert.equal(removedNeg, 1);
  assert.equal(wd.has('-1,-1'), false);

  // Cancelling durability delta: helmet -3, chest +1 (1*(-3) + 3*(+1) === 0 in old linear sum)
  const loadoutA: EquipmentLoadout = {
    ...createEmptyLoadout(),
    helmet: { itemId: 'copper_helm', count: 1, durability: 10, maxDurability: 100 },
    chest: { itemId: 'copper_chest', count: 1, durability: 10, maxDurability: 100 },
  };
  const loadoutB: EquipmentLoadout = {
    ...createEmptyLoadout(),
    helmet: { itemId: 'copper_helm', count: 1, durability: 7, maxDurability: 100 },
    chest: { itemId: 'copper_chest', count: 1, durability: 11, maxDurability: 100 },
  };
  assert.notEqual(
    buildEquipDurabilityKey(loadoutA),
    buildEquipDurabilityKey(loadoutB),
    'equip durability key must distinguish cancelling durability changes',
  );
});

// ============================================================================
// [P4-17] Online stateTimer snapshot, remote color-only cache key, floatingText clear & alpha
// ============================================================================
test('[Unit 12b][P4-17] EnemySnapshot includes stateTimer, appearance cache key includes fallbackTunicHex, and GameEngine clears floatingText & interpolates online drops/projectiles', () => {
  // 1. OnlineCombatSystem emits real stateTimer in snapshots
  const floorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  const onlineCombat = new OnlineCombatSystem({
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 5,
    getPlayers: () => [],
    getTile: () => floorCell,
    getLoadedTileFast: () => floorCell,
    getDefeatedBossCount: () => 0,
    getOnlinePlayerCount: () => 1,
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => 0,
    onDefeatedBossChanged: () => {},
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });
  onlineCombat.enemies.push({
    uid: 101,
    defId: 'slime_ling',
    name: 'Slime',
    isBoss: false,
    policy: 'charger',
    x: 4,
    y: 4,
    homeX: 4,
    homeY: 4,
    vx: 0,
    vy: 0,
    hp: 30,
    maxHp: 30,
    damage: 10,
    armor: 0,
    speed: 2,
    radius: 0.4,
    state: 'windup',
    stateTimer: 0.42,
    cooldownTimer: 0,
    hitFlashTimer: 0,
    dyingTimer: 0,
    telegraphX: 4,
    telegraphY: 4,
    telegraphRadius: 1.4,
    orbitAngle: 0,
  });
  const projected = onlineCombat.projectEnemiesForViewer(() => true);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].stateTimer, 0.42);
  const buckets = onlineCombat.buildAoiSnapshotBuckets();
  const bucketEnemies = Array.from(buckets.enemiesByChunk.values()).flat();
  assert.equal(bucketEnemies[0].stateTimer, 0.42);

  // 2. Remote color-only change produces a distinct appearance cache key
  const keyA = buildRigAppearanceCacheKey({ heldItemId: 'copper_sword' }, '#1e3a5f');
  const keyB = buildRigAppearanceCacheKey({ heldItemId: 'copper_sword' }, '#5f1e3a');
  assert.notEqual(keyA, keyB, 'color-only fallbackTunicHex change must invalidate rig appearance cache');

  // 3. GameEngine clears floatingText on mode switch and passes onlineEnemyAlpha to drops/projectiles
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/GameEngine.ts'), 'utf8');
  const startOnlineIdx = src.indexOf('public startOnlineGame(');
  const disconnectIdx = src.indexOf('public disconnectOnline(');
  const sendChatIdx = src.indexOf('public sendChat(');
  assert.ok(src.slice(startOnlineIdx, disconnectIdx).includes('this.renderer.floatingText.clear()'));
  assert.ok(src.slice(disconnectIdx, sendChatIdx).includes('this.renderer.floatingText.clear()'));
  assert.ok(
    src.includes("this.renderer.updateDroppedItems(\n      this.playMode === 'online' ? this.onlineDrops : this.droppedItems,\n      this.elapsedRealSec,\n      this.playMode === 'online' ? onlineEnemyAlpha : interpAlpha,"),
  );
  assert.ok(
    src.includes("this.renderer.updateProjectiles(\n      this.playMode === 'online' ? this.onlineProjectiles : this.combat.projectiles,\n      this.playMode === 'online' ? onlineEnemyAlpha : interpAlpha,"),
  );
});
