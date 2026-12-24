import React, { useRef, useState } from 'react';
import { evaluateBeginnerGuide } from '../simulation/BeginnerGuide';
import { ActiveModal, HudSnapshot } from '../types/entity';
import { isOnlineModalSupported } from './uiGuards';
import { useModalFocusTrap } from './useModalFocusTrap';

export type GuideTabId = 'steps' | 'controls' | 'systems' | 'automation';

interface GuideModalProps {
  hud: HudSnapshot;
  isTouchActive: boolean;
  initialTab?: GuideTabId;
  onClose: () => void;
  onOpenModal: (modal: ActiveModal) => void;
  onBuildDemoFactory: () => void;
}

const TABS: { id: GuideTabId; label: string }[] = [
  { id: 'steps', label: '冒険ステップ' },
  { id: 'controls', label: '基本操作' },
  { id: 'systems', label: '探索・製作・料理' },
  { id: 'automation', label: '電力・自動化入門' },
];

export const GuideModal: React.FC<GuideModalProps> = ({
  hud,
  isTouchActive,
  initialTab = 'steps',
  onClose,
  onOpenModal,
  onBuildDemoFactory,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const [activeTab, setActiveTab] = useState<GuideTabId>(initialTab);
  const [controlView, setControlView] = useState<'pc' | 'touch'>(isTouchActive ? 'touch' : 'pc');
  const guide = evaluateBeginnerGuide(hud);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.8)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-modal-title"
      data-testid="guide-modal"
    >
      <div className="abyss-panel rounded-lg w-full max-w-4xl p-4 sm:p-5 space-y-4 max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="space-y-1.5 border-b border-[#c89a4b]/25 pb-3">
          <div className="flex items-center justify-between gap-2">
            <h2
              id="guide-modal-title"
              className="font-display text-base sm:text-xl font-bold text-[#f5ecd7] truncate"
            >
              冒険ガイド・操作マニュアル (H)
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer shrink-0 whitespace-nowrap"
            >
              閉じる
            </button>
          </div>
          <p className="text-[11px] sm:text-xs text-[#b5ac9a]">
            迷ったら「冒険ステップ」の現在の目標を進めましょう · 進捗{' '}
            <span className="font-mono-num text-[#f5e7c9] font-semibold">
              {guide.completedCount}/{guide.totalCount}
            </span>
          </p>
        </div>

        {/* Interactive Tab Bar */}
        <div
          className="flex items-center gap-1.5 overflow-x-auto pb-1 shrink-0"
          role="tablist"
          aria-label="ガイドのカテゴリ"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`guide-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
                  active
                    ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                    : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7] hover:border-[#8c7e66]/50'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto pr-1 space-y-4 flex-1 min-h-0">
          {activeTab === 'steps' && (
            <div className="space-y-3">
              <div className="bg-[#11151f] border border-[#e2a94b]/35 rounded p-3.5 space-y-1.5">
                <div className="text-[11px] text-[#e2a94b] font-semibold">
                  {guide.allCompleted ? '全ステップ達成' : `現在の目標 · ステップ ${guide.currentStep.order}`}
                </div>
                <div className="text-sm sm:text-base font-bold text-[#f5ecd7]">
                  {guide.currentStep.title}
                </div>
                <p className="text-xs text-[#d2c9b6] leading-relaxed">
                  {isTouchActive ? guide.currentStep.touchHint : guide.currentStep.pcHint}
                </p>
              </div>

              <div className="space-y-2">
                {guide.steps.map((step) => {
                  const isCurrent = !guide.allCompleted && step.id === guide.currentStep.id;
                  return (
                    <div
                      key={step.id}
                      data-testid={`guide-step-${step.id}`}
                      className={`rounded p-3 border transition-colors ${
                        step.completed
                          ? 'bg-[#101816] border-[#34d399]/30'
                          : isCurrent
                            ? 'bg-[#171c29] border-[#e2a94b]/55'
                            : 'bg-[#11151f] border-[#8c7e66]/20'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <span
                            className={`font-mono-num text-xs font-bold shrink-0 ${
                              step.completed
                                ? 'text-[#34d399]'
                                : isCurrent
                                  ? 'text-[#fbbf24]'
                                  : 'text-[#8f8776]'
                            }`}
                          >
                            0{step.order}.
                          </span>
                          <span
                            className={`text-xs sm:text-sm font-semibold ${
                              step.completed ? 'text-[#a7f3d0]' : 'text-[#f5ecd7]'
                            }`}
                          >
                            {step.title}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`font-mono-num text-[11px] ${
                              step.completed ? 'text-[#34d399]' : 'text-[#b5ac9a]'
                            }`}
                          >
                            {step.completed ? '完了' : step.progressText}
                          </span>
                          {step.targetModal &&
                            (hud.playMode !== 'online' || isOnlineModalSupported(step.targetModal)) && (
                              <button
                                type="button"
                                onClick={() => onOpenModal(step.targetModal!)}
                                className="px-2.5 py-1 text-[11px] font-semibold rounded bg-[#1d2535] hover:bg-[#283347] border border-[#c89a4b]/40 text-[#f5e7c9] cursor-pointer whitespace-nowrap"
                              >
                                {step.actionLabel}
                              </button>
                            )}
                        </div>
                      </div>
                      <p className="mt-1.5 text-[11px] sm:text-xs text-[#b9b09e] leading-relaxed">
                        {isTouchActive ? step.touchHint : step.pcHint}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'controls' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setControlView('pc')}
                  className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer border whitespace-nowrap ${
                    controlView === 'pc'
                      ? 'bg-[#1c2938] text-[#bae6fd] border-[#38bdf8]/55'
                      : 'bg-[#121620] text-[#9e9684] border-[#8c7e66]/25 hover:text-[#e7e2d5]'
                  }`}
                >
                  PC (キーボード &amp; マウス)
                </button>
                <button
                  type="button"
                  onClick={() => setControlView('touch')}
                  className={`px-3 py-1.5 rounded text-xs font-semibold cursor-pointer border whitespace-nowrap ${
                    controlView === 'touch'
                      ? 'bg-[#1c2938] text-[#bae6fd] border-[#38bdf8]/55'
                      : 'bg-[#121620] text-[#9e9684] border-[#8c7e66]/25 hover:text-[#e7e2d5]'
                  }`}
                >
                  モバイル (タッチ操作)
                </button>
              </div>

              {controlView === 'pc' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3.5 space-y-2">
                    <h3 className="text-xs font-bold text-[#f5e7c9]">移動・採掘・戦闘</h3>
                    <dl className="space-y-1.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">移動</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">WASD / 矢印キー</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">採掘・攻撃</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">左クリック（長押し対応）</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">設置・食べる・調べる</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">右クリック / E</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">360° 盾ガード</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">Spaceキー長押し（盾装備時）</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">回避ダッシュ（短時間無敵）</dt>
                        <dd className="font-mono-num text-[#7dd3fc]">Shift キー</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">ホットバー選択</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">1〜9, 0 / ホイール</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">自動化パーツの向き回転</dt>
                        <dd className="font-mono-num text-[#38bdf8]">R キー</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">装備セット切替</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">Q キー</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">コア聖域へ帰還ワープ</dt>
                        <dd className="font-mono-num text-[#7dd3fc]">Home キー</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3.5 space-y-2">
                    <h3 className="text-xs font-bold text-[#f5e7c9]">メニュー &amp; ショートカット</h3>
                    <dl className="space-y-1.5 text-xs">
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">インベントリ・装備</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">I / Tab</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">製作・装備補強</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">C</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">調理鍋・料理図鑑</dt>
                        <dd className="font-mono-num text-[#fb923c]">O</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">12スキル・タレント</dt>
                        <dd className="font-mono-num text-[#fbbf24]">K</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">電力・自動化管理</dt>
                        <dd className="font-mono-num text-[#22d3ee]">U</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">牧場管理 (全7種家畜)</dt>
                        <dd className="font-mono-num text-[#d8b4fe]">V</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">ボス・コア・魂</dt>
                        <dd className="font-mono-num text-[#7dd3fc]">B</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">フルワールドマップ</dt>
                        <dd className="font-mono-num text-[#34d399]">M</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">オンラインチャット / ミュート</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">Enter / N</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-[#a9a08d]">冒険ガイド / 保存 / ポーズ</dt>
                        <dd className="font-mono-num text-[#f5ecd7]">H / Ctrl+S / Esc・P</dd>
                      </div>
                    </dl>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3.5 space-y-2">
                    <h3 className="text-xs font-bold text-[#f5e7c9]">タッチ基本操作</h3>
                    <ul className="space-y-1.5 text-xs text-[#d2c9b6] leading-relaxed">
                      <li>左移動エリア（左真ん中〜左下）: タップし続けるだけでその方向へ即移動、そのまま指を滑らせると360°自在に方向転換</li>
                      <li>右メインボタン（採掘/攻撃/爆破）: 周囲360°で最も近いブロックへ自動で標準が合います！長押しで連続採掘できます</li>
                      <li>サブボタン（設置/調べる/食べる/牧場）: 手持ちアイテムや近くの設備に合わせて自動変化</li>
                      <li>ガードボタン: 押し続けて360°盾防御（ダメージ大幅軽減）</li>
                      <li>方向回転ボタン: ドリル・コンベア・アーム装備中に右上へ表示</li>
                    </ul>
                  </div>

                  <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3.5 space-y-2">
                    <h3 className="text-xs font-bold text-[#f5e7c9]">直接タップ &amp; カメラ</h3>
                    <ul className="space-y-1.5 text-xs text-[#d2c9b6] leading-relaxed">
                      <li>床や設備をタップ: その場所へ直接設置したり、チェスト・レバーを操作</li>
                      <li>壁や敵を長押し: 狙った対象をその場で連続採掘・攻撃</li>
                      <li>2本指ピンチ: カメラのズームイン／ズームアウト</li>
                      <li>右上「≡」ボタン: スキル(K)・調理(O)・地図(M)・コア(B)・自動化(U)・ガイド(H)を展開</li>
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'systems' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="bg-[#11151f] border border-[#c89a4b]/25 rounded p-3.5 space-y-1.5">
                <h3 className="text-xs sm:text-sm font-bold text-[#fde68a]">1. 採掘・壁耐性・光源</h3>
                <p className="text-xs text-[#c7beab] leading-relaxed">
                  硬いバイオームの壁には「壁耐性」があり、採掘力が足りないとダメージが通りません。銅→スズ→鉄→真紅石へとツルハシを更新しながら外周へ進みましょう。暗い洞窟では松明(3番)をこまめに置くと安全です。
                </p>
              </div>

              <div className="bg-[#11151f] border border-[#c89a4b]/25 rounded p-3.5 space-y-1.5">
                <h3 className="text-xs sm:text-sm font-bold text-[#fde68a]">2. 周囲10マスチェスト &amp; 装備補強</h3>
                <p className="text-xs text-[#c7beab] leading-relaxed">
                  作業台の周囲10マス以内にあるチェストの中身は、製作画面(C)から取り出さずにそのまま素材として使えます。また上位作業台では装備を補強でき、性能+15%・最大耐久200%になります。
                </p>
              </div>

              <div className="bg-[#11151f] border border-[#fb923c]/30 rounded p-3.5 space-y-1.5">
                <h3 className="text-xs sm:text-sm font-bold text-[#fdba74]">3. 2スロット調理 &amp; 満腹管理</h3>
                <p className="text-xs text-[#c7beab] leading-relaxed">
                  調理鍋(O)で2つの食材を組み合わせるとバフ付き料理が完成します。満腹度75以上を維持すると攻撃力・最大HP +5%の恩恵があり、25未満の飢餓状態では攻撃力が低下するため食料確保が重要です。
                </p>
              </div>

              <div className="bg-[#11151f] border border-[#38bdf8]/30 rounded p-3.5 space-y-1.5">
                <h3 className="text-xs sm:text-sm font-bold text-[#7dd3fc]">4. 全20体ボス・タイタンソウル &amp; 爆弾</h3>
                <p className="text-xs text-[#c7beab] leading-relaxed">
                  第1幕〜第5幕（虚無領域含む全20体）のボスに挑戦できます。タイタンソウルを持つボスを倒すとB画面で強力な魂バフをON/OFFできます。また爆弾（3×3 / 5×5 / 虚無爆弾）で硬い壁を一気に掘削できます。
                </p>
              </div>

              <div className="bg-[#11151f] border border-[#c084fc]/35 rounded p-3.5 space-y-1.5 sm:col-span-2">
                <h3 className="text-xs sm:text-sm font-bold text-[#e9d5ff]">5. 全7種家畜の牧場(V) &amp; 4種専用ポーチ(I)</h3>
                <p className="text-xs text-[#c7beab] leading-relaxed">
                  牧場管理(V)では作物食3種・生きた虫食3種（v1.3新種プリズムモス含む）・ケルプ食1種の全7種を飼育・繁殖できます。成体は10分毎に2食消費して産物を落とし、幼体は20分毎1食×8回で成長します。インベントリ(I)下部の鉱石・種・魚・貴重品ポーチ（5→8→10枠拡張）は製作・調理素材として直接消費可能です。
                </p>
              </div>
            </div>
          )}

          {activeTab === 'automation' && (
            <div className="space-y-3">
              <div className="bg-[#11151f] border border-[#22d3ee]/35 rounded p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs sm:text-sm font-bold text-[#a5f3fc]">
                    完全自動採掘・精錬ラインの基本形
                  </h3>
                  {hud.playMode !== 'online' && (
                    <button
                      type="button"
                      data-testid="guide-build-demo-btn"
                      onClick={() => {
                        onBuildDemoFactory();
                        onClose();
                      }}
                      className="px-3 py-1.5 rounded text-xs font-semibold bg-[#1b3328] hover:bg-[#244536] border border-[#34d399]/50 text-[#a7f3d0] cursor-pointer whitespace-nowrap"
                    >
                      聖域横にサンプル工場を作って見る
                    </button>
                  )}
                </div>

                {/* Clear Visual Pipeline Flow */}
                <div className="bg-[#0b0e15] border border-[#8c7e66]/25 rounded p-2.5 text-[11px] sm:text-xs font-mono-num text-[#e7e2d5] overflow-x-auto whitespace-nowrap">
                  巨大鉱石塊 → ドリル(最大8台) → ベルトコンベア → <span className="text-[#fbbf24] font-bold">[1マス空き]</span> → ロボットアーム → 自動精錬炉 → ロボットアーム → チェスト
                </div>

                <ul className="space-y-1.5 text-xs text-[#c7beab] leading-relaxed">
                  <li>
                    <strong className="text-[#f5ecd7]">巨大鉱石塊とドリル:</strong>{' '}
                    ツルハシでは壊せません。ドリルを向けて通電すると背後1マスへ自動排出します（1台27/時・最大8台で計120/時、埋蔵1,800を15時間で採掘）。
                  </li>
                  <li>
                    <strong className="text-[#fbbf24]">ロボットアームの「1マス空きルール」:</strong>{' '}
                    アームは後方1マスの床や設備から回収し、前方1マスへ投入します。アームの真上にあるアイテムは回収できないため、コンベアの終端とアームの間に1マス空けるか直前で止めます。
                  </li>
                  <li>
                    <strong className="text-[#7dd3fc]">電力と論理回路:</strong>{' '}
                    発電機は燃料不要で信号強度23（18マス全光＋5マス減衰）を電線へ供給します。論理回路は「3入力のうちちょうど2つ通電」で出力するため、信号の中継増幅や自動ドア制御に応用できます。
                  </li>
                  <li>
                    <strong className="text-[#a7f3d0]">離れていても稼働:</strong>{' '}
                    探索で工場から離れても経過時間ぶんを一括精算します。自動化管理(U)の「+1時間テスト」で動作確認も可能です。
                  </li>
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
