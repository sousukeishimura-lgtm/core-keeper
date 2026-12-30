import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { createEmptyLoadout, createStarterHotbar, createStarterInventory } from './data/registry';
import { GameEngine } from './engine/GameEngine';
import { createInitialPouches } from './simulation/InventorySystem';
import { createInitialSkillsState } from './simulation/SurvivalSystem';
import { DebugMetrics, HudSnapshot } from './types/entity';
import type { TouchControlMode } from './ui/PauseModal';
import { HudOverlay } from './ui/HudOverlay';
import { TitleOverlay } from './ui/TitleOverlay';
import { AllyEdgeIndicators } from './ui/AllyEdgeIndicators';
import { ChatBox } from './ui/ChatBox';
import { safeLocalStorageSet, setLocalStorageErrorHandler } from './storage/safeLocalStorage';

const AutomationModal = lazy(() =>
  import('./ui/AutomationModal').then((m) => ({ default: m.AutomationModal })),
);
const CookingModal = lazy(() =>
  import('./ui/CookingModal').then((m) => ({ default: m.CookingModal })),
);
const CoreModal = lazy(() =>
  import('./ui/CoreModal').then((m) => ({ default: m.CoreModal })),
);
const CraftingPanel = lazy(() =>
  import('./ui/CraftingPanel').then((m) => ({ default: m.CraftingPanel })),
);
const DebugOverlay = lazy(() =>
  import('./ui/DebugOverlay').then((m) => ({ default: m.DebugOverlay })),
);
const GuideModal = lazy(() =>
  import('./ui/GuideModal').then((m) => ({ default: m.GuideModal })),
);
const InventoryModal = lazy(() =>
  import('./ui/InventoryModal').then((m) => ({ default: m.InventoryModal })),
);
const MobileTouchControls = lazy(() =>
  import('./ui/MobileTouchControls').then((m) => ({ default: m.MobileTouchControls })),
);
const PauseModal = lazy(() =>
  import('./ui/PauseModal').then((m) => ({ default: m.PauseModal })),
);
const RanchModal = lazy(() =>
  import('./ui/RanchModal').then((m) => ({ default: m.RanchModal })),
);
const SkillTreeModal = lazy(() =>
  import('./ui/SkillTreeModal').then((m) => ({ default: m.SkillTreeModal })),
);
const WorldMapModal = lazy(() =>
  import('./ui/WorldMapModal').then((m) => ({ default: m.WorldMapModal })),
);

const TOUCH_MODE_STORAGE_KEY = 'abyssal_touch_mode';

function detectInitialTouchMode(): TouchControlMode {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('touch') === '1') return 'on';
    if (params.get('touch') === '0') return 'off';
    const saved = window.localStorage.getItem(TOUCH_MODE_STORAGE_KEY);
    if (saved === 'auto' || saved === 'on' || saved === 'off') return saved;
  } catch {
    // Ignore storage/URL errors
  }
  return 'auto';
}

function detectTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return coarse || window.innerWidth < 900;
}

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  activeModal: 'none',
  openChestId: null,
  craftStationKind: 'hand',
  craftStationTier: 0,
  craftStationCoords: null,
  nearbyChestCount: 0,
  hp: 100,
  maxHp: 100,
  armorTotal: 6,
  attackTotal: 10,
  miningPowerTotal: 43,
  blockReductionPct: 55,
  blocking: false,
  hunger: 70,
  maxHunger: 100,
  wellFedThreshold: 75,
  hungerDamagePct: 0,
  permanentMaxHpBonus: 0,
  ancientCoins: 250,
  skills: createInitialSkillsState(),
  activeFoodBuff: null,
  cookingPot: { input1: null, input2: null, outputDish: null, outputCount: 0 },
  cookingCodex: [],
  miningLevel: 1,
  miningXp: 0,
  miningXpNext: 25,
  playerX: 0,
  playerY: 3,
  biomeId: 'primordial_dirt',
  biomeName: '始原の土窟',
  seed: 20260417,
  hardMode: false,
  selectedHotbarIndex: 0,
  activeLoadoutIndex: 0,
  loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
  hotbar: createStarterHotbar(),
  inventory: createStarterInventory(),
  pouches: createInitialPouches(),
  chests: [],
  hoveredTileName: null,
  hoveredTileHp: null,
  hoveredTileCoords: null,
  nearbyInteractKind: null,
  activeBoss: null,
  bossSummaries: [],
  socketedCores: [],
  unlockedSoulIds: [],
  activeSoulIds: [],
  greatBarrierUnlocked: false,
  cattle: [],
  troughs: [],
  saps: [],
  tilesMined: 0,
  blocksPlaced: 0,
  enemiesDefeated: 0,
  muted: false,
  lastSavedAt: null,
  hasExistingSave: false,
  toastMessage: null,
  placementDir: 1,
  dashCooldownRatio: 0,
  automationSummary: {
    totalDevices: 0,
    generatorCount: 0,
    poweredDeviceCount: 0,
    activeDrillCount: 0,
    totalOrePerHour: 0,
    boulders: [],
    arms: [],
    furnaces: [],
  },
  playMode: 'local',
  onlineStatus: 'disconnected',
  onlinePlayerCount: 0,
  onlineNickname: '',
  onlineProfile: null,
};

const INITIAL_DEBUG: DebugMetrics = {
  fps: 60,
  frameMs: 16.6,
  drawCalls: 0,
  loadedChunks: 0,
  playerX: 0.5,
  playerY: 3.2,
  biomeId: 'primordial_dirt',
  biomeName: '始原の土窟',
  storageUsedKb: 0,
  workerQueueMs: 0,
  timeScale: 1,
  isSoftwareGl: false,
  activeEnemies: 0,
  dpr: 1,
  renderedGroundInstances: 0,
  renderedWallInstances: 0,
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GameEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [debugMetrics, setDebugMetrics] = useState<DebugMetrics>(INITIAL_DEBUG);
  const [showDebug, setShowDebug] = useState(false);
  const showDebugRef = useRef(false);
  const [iconUrls, setIconUrls] = useState<Map<string, string>>(() => new Map());
  const [touchMode, setTouchMode] = useState<TouchControlMode>(() => detectInitialTouchMode());
  const [isAutoTouch, setIsAutoTouch] = useState<boolean>(() => detectTouchViewport());

  useEffect(() => {
    showDebugRef.current = showDebug;
    engineRef.current?.setDebugEnabled(showDebug);
  }, [showDebug]);

  useEffect(() => {
    const updateTouchEnv = () => setIsAutoTouch(detectTouchViewport());
    window.addEventListener('resize', updateTouchEnv);
    window.addEventListener('orientationchange', updateTouchEnv);
    return () => {
      window.removeEventListener('resize', updateTouchEnv);
      window.removeEventListener('orientationchange', updateTouchEnv);
    };
  }, []);

  const showTouchControls =
    touchMode === 'on' ? true : touchMode === 'off' ? false : isAutoTouch;

  const touchModeMountedRef = useRef(false);
  const handleCycleTouchMode = useCallback(() => {
    setTouchMode((prev) =>
      prev === 'auto' ? 'on' : prev === 'on' ? 'off' : 'auto',
    );
  }, []);

  useEffect(() => {
    if (!touchModeMountedRef.current) {
      touchModeMountedRef.current = true;
      return;
    }
    safeLocalStorageSet(TOUCH_MODE_STORAGE_KEY, touchMode);
  }, [touchMode]);

  const handleCloseModal = useCallback(() => engineRef.current?.setActiveModal('none'), []);
  const handleSendChat = useCallback((text: string) => engineRef.current?.sendChat(text), []);
  const handleToggleInventory = useCallback(() => engineRef.current?.toggleModal('inventory'), []);
  const handleToggleCrafting = useCallback(() => engineRef.current?.openHandOrNearbyCrafting(), []);
  const handleToggleCoreModal = useCallback(() => engineRef.current?.toggleModal('core'), []);
  const handleToggleSkills = useCallback(() => engineRef.current?.toggleModal('skills'), []);
  const handleToggleCooking = useCallback(() => engineRef.current?.toggleModal('cooking'), []);
  const handleToggleWorldMap = useCallback(() => engineRef.current?.toggleModal('worldmap'), []);
  const handleToggleAutomation = useCallback(() => engineRef.current?.toggleModal('automation'), []);
  const handleToggleRanch = useCallback(() => engineRef.current?.toggleModal('ranch'), []);
  const handleToggleGuide = useCallback(() => engineRef.current?.toggleModal('guide'), []);
  const handleTogglePause = useCallback(() => engineRef.current?.togglePause(), []);
  const handleToggleMute = useCallback(() => engineRef.current?.toggleMute(), []);
  const handleQuickSave = useCallback(() => void engineRef.current?.saveAll(true), []);
  const handleSelectHotbar = useCallback((idx: number) => engineRef.current?.selectHotbar(idx), []);
  const handleRespawn = useCallback(() => engineRef.current?.respawnAtCore(), []);
  const handleWarpHome = useCallback(() => engineRef.current?.warpToHome(), []);
  const handleWarpAlly = useCallback((playerId: string) => engineRef.current?.warpToAlly(playerId), []);

  useEffect(() => {
    setLocalStorageErrorHandler((msg) => {
      engineRef.current?.showToast(msg);
    });
    return () => {
      setLocalStorageErrorHandler(null);
    };
  }, []);

  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    const params = new URLSearchParams(window.location.search);
    const autoStart = params.get('autostart') === '1';

    const engine = new GameEngine(
      container,
      {
        onHudUpdate: (nextHud) => setHud(nextHud),
        onDebugUpdate: (metrics) => {
          if (showDebugRef.current) {
            setDebugMetrics(metrics);
          }
        },
        onToggleDebug: () => setShowDebug((v) => !v),
        onIconsReady: (icons) => setIconUrls(new Map(icons)),
      },
      autoStart,
    );
    engineRef.current = engine;
    engine.setDebugEnabled(showDebugRef.current);

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setTouchModeActive(showTouchControls);
  }, [showTouchControls]);

  const handleMinimapRef = useCallback((el: HTMLCanvasElement | null) => {
    engineRef.current?.setMinimapCanvas(el);
  }, []);

  const handleTouchMove = useCallback((x: number, y: number) => {
    engineRef.current?.setTouchMove(x, y);
  }, []);

  const handleTouchPrimary = useCallback((down: boolean, aimX?: number, aimY?: number) => {
    engineRef.current?.setTouchPrimary(down, aimX, aimY);
  }, []);

  const handleTouchSecondary = useCallback((down: boolean, aimX?: number, aimY?: number) => {
    engineRef.current?.setTouchSecondary(down, aimX, aimY);
  }, []);

  const handleTouchBlock = useCallback((down: boolean) => {
    engineRef.current?.setTouchBlock(down);
  }, []);

  const handleTouchDash = useCallback(() => {
    engineRef.current?.triggerDash();
  }, []);

  const handleCycleHotbar = useCallback((delta: 1 | -1) => {
    engineRef.current?.cycleHotbarOccupied(delta);
  }, []);

  const handleCycleLoadout = useCallback(() => {
    engineRef.current?.cycleLoadout();
  }, []);

  const handleRotatePlacement = useCallback(() => {
    engineRef.current?.rotatePlacementDir();
  }, []);

  const handleGetWorldMapData = useCallback(
    () => engineRef.current?.getWorldMapData() ?? null,
    [],
  );

  const handleGetWorldMapRevision = useCallback(
    () => engineRef.current?.getWorldMapRevision() ?? 0,
    [],
  );

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#0b0d11] select-none">
      <div
        ref={canvasMountRef}
        data-testid="game-canvas-mount"
        className="w-full h-full touch-none-strict"
      />

      {hud.phase === 'title' && (
        <TitleOverlay
          seed={hud.seed}
          hasExistingSave={hud.hasExistingSave}
          isTouchActive={showTouchControls}
          initialOnlineNickname={hud.onlineNickname ?? ''}
          onlineProfile={hud.onlineProfile ?? null}
          onStart={(seed) => engineRef.current?.startGame(seed)}
          onStartOnline={(nickname) => engineRef.current?.startOnlineGame(nickname)}
          onNewWorld={(seed) => void engineRef.current?.resetWorldWithSeed(seed, true)}
          onImportSave={(file) => void engineRef.current?.importSaveFile(file)}
          onModeChange={(mode) => engineRef.current?.setTitleSelectedMode(mode)}
        />
      )}

      {(hud.phase === 'playing' || hud.phase === 'paused') && (
        <HudOverlay
          hud={hud}
          iconUrls={iconUrls}
          isTouchActive={showTouchControls}
          onSelectHotbar={handleSelectHotbar}
          onToggleInventory={handleToggleInventory}
          onToggleCrafting={handleToggleCrafting}
          onToggleCoreModal={handleToggleCoreModal}
          onToggleSkills={handleToggleSkills}
          onToggleCooking={handleToggleCooking}
          onToggleWorldMap={handleToggleWorldMap}
          onToggleAutomation={handleToggleAutomation}
          onToggleRanch={handleToggleRanch}
          onToggleGuide={handleToggleGuide}
          onToggleMute={handleToggleMute}
          onTogglePause={handleTogglePause}
          onQuickSave={handleQuickSave}
          onWarpHome={handleWarpHome}
          onWarpAlly={handleWarpAlly}
          onMinimapCanvasRef={handleMinimapRef}
        />
      )}

      {hud.phase === 'playing' && hud.playMode === 'online' && (
        <>
          <AllyEdgeIndicators
            allies={hud.onlineAllies ?? []}
            selfX={hud.playerX}
            selfY={hud.playerY}
          />
          <ChatBox
            messages={hud.chatMessages ?? []}
            openSignal={hud.chatOpenSignal ?? 0}
            isTouchActive={showTouchControls}
            onSend={handleSendChat}
          />
        </>
      )}

      <Suspense fallback={null}>
        {hud.phase === 'playing' && hud.activeModal === 'none' && showTouchControls && (
          <MobileTouchControls
            hud={hud}
            iconUrls={iconUrls}
            onMove={handleTouchMove}
            onPrimaryChange={handleTouchPrimary}
            onSecondaryChange={handleTouchSecondary}
            onBlockChange={handleTouchBlock}
            onDash={handleTouchDash}
            onCycleHotbar={handleCycleHotbar}
            onCycleLoadout={handleCycleLoadout}
            onRotatePlacement={handleRotatePlacement}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'inventory' && (
          <InventoryModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={handleCloseModal}
            onSwitchLoadout={(idx) => engineRef.current?.switchLoadout(idx)}
            onSwapSlots={(a, b) => engineRef.current?.swapSlots(a, b)}
            onQuickAction={(ref) => engineRef.current?.quickEquipOrTransfer(ref)}
            onRenameChest={(id, label) => engineRef.current?.renameChest(id, label)}
            onDepositAll={() => engineRef.current?.depositAllToOpenChest()}
            onStoreToPouches={() => engineRef.current?.storeToPouches()}
            onUpgradePouch={(kind) => engineRef.current?.upgradePouch(kind)}
            onCraftAllIngots={() => engineRef.current?.craftAllIngots()}
            onQuickStackNearby={() => engineRef.current?.quickStackToNearbyChests()}
            onSortInventory={() => engineRef.current?.sortPlayerInventory()}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'crafting' && (
          <CraftingPanel
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onCraft={(id, count) => engineRef.current?.craftById(id, count)}
            onCraftAllIngots={() => engineRef.current?.craftAllIngots()}
            onReinforce={(ref) => engineRef.current?.reinforceByRef(ref)}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'core' && (
          <CoreModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onSocketCore={(coreId) => engineRef.current?.socketBossCore(coreId)}
            onToggleSoul={(soulId) => engineRef.current?.toggleBossSoul(soulId)}
            onTeleportBoss={(bossId, tx, ty) => engineRef.current?.warpToArena(bossId, tx, ty)}
            onBuyMerchantOffer={(offerId) => engineRef.current?.buyMerchantOffer(offerId)}
            onSellAncientGem={() => engineRef.current?.sellAncientGem()}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'ranch' && (
          <RanchModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onBuildDemoRanch={() => engineRef.current?.buildDemoRanchBesideSanctuary()}
            onSimulateTime={(mins) => engineRef.current?.simulateRanchTime(mins)}
            onHandFeed={(id) => engineRef.current?.handFeedCattle(id)}
            onToggleBreeding={(id) => engineRef.current?.toggleCattleBreeding(id)}
            onStockTrough={(key, itemId, amt) =>
              engineRef.current?.stockTrough(key, itemId, amt)
            }
            onGrantPhase5Kit={() => engineRef.current?.grantPhase5Kit()}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'skills' && (
          <SkillTreeModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onAllocateTalent={(skillId, talentId) =>
              engineRef.current?.allocateTalent(skillId, talentId)
            }
            onResetSkillTalents={(skillId) =>
              engineRef.current?.resetSkillTalentsWithCoins(skillId)
            }
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'cooking' && (
          <CookingModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onSetInput={(slotIndex, itemId) =>
              engineRef.current?.setCookingInput(slotIndex, itemId)
            }
            onCook={() => engineRef.current?.cookInPot()}
            onTakeOutput={() => engineRef.current?.takeCookedDish()}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'worldmap' && (
          <WorldMapModal
            getWorldMapData={handleGetWorldMapData}
            getWorldMapRevision={handleGetWorldMapRevision}
            onWarpAlly={(playerId) => engineRef.current?.warpToAlly(playerId)}
            onClose={() => engineRef.current?.setActiveModal('none')}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'automation' && (
          <AutomationModal
            hud={hud}
            iconUrls={iconUrls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onSetArmFilter={(armKey, filterItemId) =>
              engineRef.current?.setRobotArmFilter(armKey, filterItemId)
            }
            onBuildDemoFactory={() => engineRef.current?.buildDemoFactory()}
            onSimulateOfflineHour={() => engineRef.current?.simulateAutomationOffline(1)}
            onGrantAutomationKit={() => engineRef.current?.grantAutomationKit()}
            onRotatePlacement={() => engineRef.current?.rotatePlacementDir()}
          />
        )}

        {hud.phase === 'playing' && hud.activeModal === 'guide' && (
          <GuideModal
            hud={hud}
            isTouchActive={showTouchControls}
            onClose={() => engineRef.current?.setActiveModal('none')}
            onOpenModal={(modal) => {
              if (modal === 'crafting') {
                engineRef.current?.openHandOrNearbyCrafting();
              } else {
                engineRef.current?.setActiveModal(modal);
              }
            }}
            onBuildDemoFactory={() => engineRef.current?.buildDemoFactory()}
          />
        )}

        {hud.phase === 'paused' && (
          <PauseModal
            hud={hud}
            touchMode={touchMode}
            onCycleTouchMode={handleCycleTouchMode}
            onResume={() => engineRef.current?.togglePause()}
            onToggleHardMode={() => engineRef.current?.toggleHardMode()}
            onSave={() => void engineRef.current?.saveAll(true)}
            onExport={() => void engineRef.current?.exportSaveFile()}
            onImport={(file) => void engineRef.current?.importSaveFile(file)}
            onResetWorld={() =>
              void engineRef.current?.resetWorldWithSeed(
                Math.floor(Math.random() * 89999999 + 10000000),
                true,
              )
            }
            onReturnTitle={() => engineRef.current?.setPhase('title')}
          />
        )}
      </Suspense>

      {hud.phase === 'gameover' && (
        <div
          className="abyss-backdrop fixed inset-0 z-30 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(14, 7, 9, 0.84)' }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="gameover-title"
        >
          <div className="abyss-panel rounded-lg max-w-md w-full p-6 space-y-5">
            <div className="space-y-1">
              <h2 id="gameover-title" className="font-display text-2xl font-bold text-[#fca5a5]">
                力尽きた…
              </h2>
              <p className="text-xs text-[#c7beab]">
                地底の闇に倒れましたが、装備と拠点は保たれています。
              </p>
            </div>

            <div className="grid grid-cols-3 gap-3 py-3 border-y border-[#c89a4b]/20">
              <div>
                <div className="text-[11px] text-[#a9a08d]">討伐数</div>
                <div className="font-mono-num text-xl font-semibold text-[#f5ecd7]">
                  {hud.enemiesDefeated}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#a9a08d]">採掘タイル</div>
                <div className="font-mono-num text-xl font-semibold text-[#f5ecd7]">
                  {hud.tilesMined}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#a9a08d]">コア奉納</div>
                <div className="font-mono-num text-xl font-semibold text-[#38bdf8]">
                  {hud.socketedCores.length}/3
                </div>
              </div>
            </div>

            <button
              type="button"
              data-start="true"
              data-testid="gameover-respawn-btn"
              disabled={hud.playMode === 'online' && hud.onlineStatus !== 'connected'}
              onClick={handleRespawn}
              className={`w-full min-h-[44px] py-2.5 px-4 text-sm font-bold rounded-md transition-colors ${
                hud.playMode === 'online' && hud.onlineStatus !== 'connected'
                  ? 'bg-[#2a2f3a] text-[#8f8778] cursor-not-allowed'
                  : 'text-[#13110d] bg-[#e2a94b] hover:bg-[#f0be67] cursor-pointer'
              }`}
            >
              {hud.playMode === 'online' && hud.onlineStatus !== 'connected'
                ? 'サーバー再接続待機中...'
                : 'コア聖域で復活する'}
            </button>
          </div>
        </div>
      )}

      {showDebug && (
        <Suspense fallback={null}>
          <DebugOverlay
            playMode={hud.playMode}
            metrics={debugMetrics}
            bossSummaries={hud.bossSummaries}
            onSetTimeScale={(scale) => engineRef.current?.setTimeScale(scale)}
            onTeleport={(tx, ty) => engineRef.current?.teleportTo(tx, ty, { bypassBarrierLock: true })}
            onGrantCombatKit={() => engineRef.current?.grantDevCombatKit()}
            onGrantAutomationKit={() => engineRef.current?.grantAutomationKit()}
            onBuildDemoFactory={() => engineRef.current?.buildDemoFactory()}
            onSimulateOfflineHour={() => engineRef.current?.simulateAutomationOffline(1)}
            onBuildDemoRanch={() => engineRef.current?.buildDemoRanchBesideSanctuary()}
            onGrantPhase5Kit={() => engineRef.current?.grantPhase5Kit()}
            onClose={() => setShowDebug(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
