import { ActiveModal, HudSnapshot } from '../types/entity';

export interface GuideStepStatus {
  id: string;
  order: number;
  title: string;
  shortTask: string;
  pcHint: string;
  touchHint: string;
  completed: boolean;
  progressText: string;
  targetModal?: ActiveModal;
  actionLabel?: string;
}

export interface BeginnerGuideState {
  steps: GuideStepStatus[];
  currentStep: GuideStepStatus;
  completedCount: number;
  totalCount: number;
  allCompleted: boolean;
}

export const GUIDE_CRAFT_CHECK_ITEM_IDS = [
  'copper_ingot',
  'tin_pickaxe',
  'iron_pickaxe',
  'copper_helm',
  'copper_chest',
  'copper_legs',
  'iron_sword',
  'arcane_staff',
] as const;

export function hasAnyItem(hud: HudSnapshot, ids: readonly string[]): boolean {
  const idSet = new Set(ids);
  for (const s of hud.hotbar) {
    if (s && idSet.has(s.itemId) && s.count > 0) return true;
  }
  for (const s of hud.inventory) {
    if (s && idSet.has(s.itemId) && s.count > 0) return true;
  }
  if (hud.pouches) {
    for (const pouch of Object.values(hud.pouches)) {
      if (!pouch?.slots) continue;
      for (const s of pouch.slots) {
        if (s && idSet.has(s.itemId) && s.count > 0) return true;
      }
    }
  }
  if (hud.loadouts) {
    for (const loadout of hud.loadouts) {
      if (!loadout) continue;
      for (const s of Object.values(loadout)) {
        if (s && idSet.has(s.itemId) && s.count > 0) return true;
      }
    }
  }
  return false;
}

function hasCookedDish(hud: HudSnapshot): boolean {
  for (const s of hud.hotbar) {
    if (s?.cookedData) return true;
  }
  for (const s of hud.inventory) {
    if (s?.cookedData) return true;
  }
  return hud.activeFoodBuff !== null || hud.cookingCodex.length > 0;
}

/**
 * Pure progression evaluator for the Beginner Objective Tracker & Field Manual.
 * Computes live completion state from HudSnapshot with zero side effects.
 */
export function evaluateBeginnerGuide(hud: HudSnapshot): BeginnerGuideState {
  const minedDone = hud.tilesMined >= 5;
  const oreCollectedDone = hud.blocksPlaced >= 1 || hud.tilesMined >= 10;
  const craftOrGearDone =
    hud.craftStationTier >= 1 ||
    hud.armorTotal > 6 ||
    hud.attackTotal > 10 ||
    hasAnyItem(hud, GUIDE_CRAFT_CHECK_ITEM_IDS);
  const cookingDone = hasCookedDish(hud);
  const skillValues = Object.values(hud.skills);
  const skillDone =
    skillValues.some((s) => s.level >= 2) ||
    skillValues.some((s) => Object.values(s.talents).some((rank) => rank > 0)) ||
    hud.enemiesDefeated >= 2;
  const automationDone =
    hud.automationSummary.totalDevices >= 3 || hud.automationSummary.activeDrillCount >= 1;
  const bossesDone = hud.socketedCores.length >= 3 || hud.greatBarrierUnlocked;

  const steps: GuideStepStatus[] = [
    {
      id: 'mine_walls',
      order: 1,
      title: '壁を掘って資源を集める',
      shortTask: `周囲の壁を5マス採掘する (${Math.min(5, hud.tilesMined)}/5)`,
      pcHint:
        '1番の銅のツルハシを選び、近くの土壁を左クリック長押しで採掘しましょう。松明(2番)を右クリック/Eで置くと視界が広がります。',
      touchHint:
        'ホットバー1番を選び、左スティックで壁に近づいて右の「採掘」ボタン長押し（または壁を直接長押し）で掘れます。',
      completed: minedDone,
      progressText: `${Math.min(5, hud.tilesMined)}/5 マス`,
    },
    {
      id: 'gather_ore',
      order: 2,
      title: '松明や橋・設備を床に置く',
      shortTask: '2番の松明・3番の木の橋・4番の土ブロック（またはCキーで製作した作業台・チェスト）を設置する',
      pcHint:
        '2番の松明・3番の木の橋・4番の土ブロック（またはCキーで製作した作業台・チェスト）を選び、空いている床を右クリック（またはEキー）で設置できます。',
      touchHint:
        '2番の松明や3番の木の橋・製作した作業台を選び、サブボタン「設置」（または空いている床を直接タップ）で設置できます。',
      completed: oreCollectedDone,
      progressText: oreCollectedDone ? '達成' : `設置 ${hud.blocksPlaced}/1`,
    },
    {
      id: 'craft_gear',
      order: 3,
      title: '装備や道具を製作する',
      shortTask: '製作パネル(C)から武器・防具や作業台を作る',
      pcHint:
        'Cキーで製作画面を開きます。周囲10マス以内のチェスト内素材も自動で使えるため、拠点にチェストを置くと便利です。',
      touchHint:
        '画面上部の「C」ボタンで製作画面を開き、装備や道具を作ってみましょう（周囲10マスのチェスト素材も自動参照）。',
      completed: craftOrGearDone,
      progressText: craftOrGearDone ? '達成' : '製作画面で確認',
      targetModal: 'crafting',
      actionLabel: '製作を開く (C)',
    },
    {
      id: 'cook_food',
      order: 4,
      title: '2スロット調理でバフを得る',
      shortTask: '調理鍋(O)で食材を2つ組み合わせて料理を作る',
      pcHint:
        'Oキーで調理鍋を開き、キノコやベリー・魚など2つの食材を合成します。満腹度75以上で攻撃力と最大HPが+5%上がります。',
      touchHint:
        '右上メニュー内の「O 調理」から2つの食材を組み合わせて料理しましょう。満腹75以上でバフが付きます。',
      completed: cookingDone,
      progressText: cookingDone ? `達成 (${hud.cookingCodex.length}種)` : '料理未作成',
      targetModal: 'cooking',
      actionLabel: '調理を開く (O)',
    },
    {
      id: 'combat_skills',
      order: 5,
      title: '戦闘とスキル育成を試す',
      shortTask: '敵を2体倒すか、いずれかのスキルをLv.2にする',
      pcHint:
        '製作した武器（または1番のツルハシ）で攻撃し、Spaceキー長押し（盾装備時）で360°ガードできます。Kキーで12種のスキルとタレントを確認できます。',
      touchHint:
        '製作した武器（または1番のツルハシ）で攻撃し、「ガード」ボタンで防御できます。右上メニューの「K スキル」で成長状況を確認できます。',
      completed: skillDone,
      progressText: skillDone ? '達成' : `討伐 ${Math.min(2, hud.enemiesDefeated)}/2`,
      targetModal: 'skills',
      actionLabel: 'スキルを開く (K)',
    },
    {
      id: 'automation_factory',
      order: 6,
      title: '電力と自動採掘工場を組む',
      shortTask: '自動化画面(U)で発電機・ドリル・アームを稼働させる',
      pcHint:
        'Uキーの自動化管理から「聖域横にサンプル自動工場を構築」を押すと、鉱石塊→ドリル→コンベア→1マス空き→アーム→精錬炉→チェストの完成形をすぐ体験できます。',
      touchHint:
        '右上メニューの「U 自動化」を開き、「聖域横にサンプル自動工場を構築」を押すと自動採掘〜精錬ラインをすぐ体験できます。',
      completed: automationDone,
      progressText: automationDone
        ? `稼働中 (${hud.automationSummary.totalDevices}台)`
        : `${hud.automationSummary.totalDevices}/3 設備`,
      targetModal: 'automation',
      actionLabel: '自動化を開く (U)',
    },
    {
      id: 'arc1_bosses',
      order: 7,
      title: '3体のボスを倒し大障壁を解放する',
      shortTask: `ボスを討伐し、コアを3つ奉納する (${hud.socketedCores.length}/3)`,
      pcHint:
        'Bキーで第1幕〜第5幕の全20体ボスの座標とタイタンソウルを確認できます。第1幕ボス3体のコアを聖域の台座に奉納すると外周の大障壁が解放されます。',
      touchHint:
        '右上メニューの「B コア」で全20体ボスの居場所を確認し、第1幕3体のコアを聖域の台座へ奉納して大障壁を解放しましょう。',
      completed: bossesDone,
      progressText: bossesDone ? '大障壁 解放済' : `${hud.socketedCores.length}/3 コア`,
      targetModal: 'core',
      actionLabel: 'ボス・コアを開く (B)',
    },
    {
      id: 'phase5_ranch',
      order: 8,
      title: '全7種家畜の牧場と専用ポーチを活用する',
      shortTask: `牧場(V)で家畜を飼育する (${hud.cattle?.length ?? 0}頭)`,
      pcHint:
        'Vキーで牧場管理を開き「聖域横に全7種デモ牧場を構築」を押すと、全7種（作物・虫・ケルプ食）の飼育・繁殖と産物生産をすぐ体験できます。Iキーの4種専用ポーチも活用しましょう。',
      touchHint:
        '右上メニューの「V 牧場」から「聖域横に全7種デモ牧場を構築」を押すと、全7種の飼育と産物生産をすぐ体験できます。',
      completed: (hud.cattle?.length ?? 0) >= 1,
      progressText:
        (hud.cattle?.length ?? 0) >= 1 ? `飼育中 (${hud.cattle.length}頭)` : '牧場未構築',
      targetModal: 'ranch',
      actionLabel: '牧場を開く (V)',
    },
  ];

  const ONLINE_EXCLUDED_STEP_IDS = new Set(['cook_food', 'automation_factory', 'phase5_ranch']);
  const visibleSteps =
    hud.playMode === 'online'
      ? steps
          .filter((s) => !ONLINE_EXCLUDED_STEP_IDS.has(s.id))
          .map((s, idx) => ({ ...s, order: idx + 1 }))
      : steps;

  const completedCount = visibleSteps.filter((s) => s.completed).length;
  const firstIncomplete = visibleSteps.find((s) => !s.completed);
  const currentStep = firstIncomplete ?? visibleSteps[visibleSteps.length - 1];

  return {
    steps: visibleSteps,
    currentStep,
    completedCount,
    totalCount: visibleSteps.length,
    allCompleted: completedCount === visibleSteps.length,
  };
}
