import React, { useRef, useState } from 'react';
import { ALL_SKILLS, SKILL_CONFIG, getSkillDef } from '../data/registry';
import {
  getAvailableTalentPoints,
  getSpentTalentPoints,
  getTotalTalentPoints,
} from '../simulation/SurvivalSystem';
import { HudSnapshot, SkillId } from '../types/entity';
import { useModalFocusTrap } from './useModalFocusTrap';

interface SkillTreeModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onAllocateTalent: (skillId: SkillId, talentId: string) => void;
  onResetSkillTalents: (skillId: SkillId) => void;
}

function formatPassiveTotal(skillId: SkillId, level: number): string {
  const def = getSkillDef(skillId);
  const val = def.passivePerLevel * level;
  if (def.passivePerLevel >= 1) {
    return `+${Math.round(val)}`;
  }
  return `+${(val * 100).toFixed(1)}%`;
}

export const SkillTreeModal: React.FC<SkillTreeModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onAllocateTalent,
  onResetSkillTalents,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const [selectedSkillId, setSelectedSkillId] = useState<SkillId>('mining');

  const selectedDef = getSkillDef(selectedSkillId);
  const selectedProg = hud.skills[selectedSkillId];
  const totalPts = getTotalTalentPoints(selectedProg.level);
  const spentPts = getSpentTalentPoints(selectedProg);
  const availPts = getAvailableTalentPoints(selectedProg);
  const canReset = spentPts > 0 && hud.ancientCoins >= SKILL_CONFIG.talentResetCoinCost;
  const xpPct =
    selectedProg.level >= SKILL_CONFIG.maxLevel || selectedProg.xpNext <= 0
      ? 100
      : Math.min(100, (selectedProg.xp / selectedProg.xpNext) * 100);
  const coinIcon = iconUrls.get('ancient_coin');

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="abyss-backdrop fixed inset-0 z-30 flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="skills-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-5xl p-3.5 sm:p-5 flex flex-col gap-3 sm:gap-4 max-h-[92dvh]">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#c89a4b]/25 pb-2.5 sm:pb-3 shrink-0">
          <div className="min-w-0">
            <h2 id="skills-modal-title" className="font-display text-lg sm:text-xl font-bold text-[#f5ecd7]">
              12スキル · タレントツリー
            </h2>
            <p className="text-[11px] sm:text-xs text-[#a9a08d]">
              Lv 1–100 · 5Lvごとに1P（最大20P） · 200コインで振直可
            </p>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-1.5 text-xs text-[#f5e7c9] bg-[#0e1118] border border-[#c89a4b]/35 px-2.5 sm:px-3 py-1.5 rounded">
              {coinIcon && (
                <img src={coinIcon} alt="" className="w-4 h-4 pixelated" draggable={false} />
              )}
              <span className="text-[#a9a08d] hidden sm:inline">古代コイン</span>
              <strong className="font-mono-num text-[#fbbf24]">{hud.ancientCoins}</strong>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="abyss-btn-close cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>閉じる</span>
              <span className="abyss-kbd">Esc</span>
            </button>
          </div>
        </div>

        {/* Main Split Layout: Top horizontal rail on mobile | Left rail on desktop */}
        <div className="flex flex-col lg:grid lg:grid-cols-[290px_1fr] gap-3 sm:gap-4 min-h-0 flex-1 overflow-hidden">
          {/* 12 Skills Rail */}
          <div
            className="flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-y-auto no-scrollbar pb-1 lg:pb-0 lg:pr-1 shrink-0"
            role="listbox"
            aria-label="12スキル一覧"
          >
            {ALL_SKILLS.map((def) => {
              const prog = hud.skills[def.id];
              const unspent = getAvailableTalentPoints(prog);
              const isSelected = def.id === selectedSkillId;
              const pct =
                prog.level >= SKILL_CONFIG.maxLevel || prog.xpNext <= 0
                  ? 100
                  : Math.min(100, (prog.xp / prog.xpNext) * 100);

              return (
                <button
                  key={def.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-skill-id={def.id}
                  onClick={() => setSelectedSkillId(def.id)}
                  className={`min-w-[132px] lg:min-w-0 lg:w-full shrink-0 text-left px-2.5 sm:px-3 py-2 rounded border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#1f2636] border-[#e2a94b] text-[#f8f3e6]'
                      : 'bg-[#10141d] border-[#8c7e66]/20 text-[#cbc2ae] hover:border-[#c89a4b]/55'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: def.accentHex }}
                      />
                      <span className="text-xs sm:text-sm font-semibold truncate">{def.name}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {unspent > 0 && (
                        <span className="font-mono-num text-[10px] sm:text-[11px] font-bold text-[#fbbf24]">
                          +{unspent}P
                        </span>
                      )}
                      <span className="font-mono-num text-[11px] sm:text-xs text-[#f5ecd7]">
                        Lv.{prog.level}
                      </span>
                    </div>
                  </div>
                  <div className="mt-1.5 h-1.5 bg-[#090b10] rounded-xs overflow-hidden">
                    <div
                      className="h-full transition-all duration-150"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: def.accentHex,
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Detail Panel */}
          <div className="bg-[#0e121a] border border-[#8c7e66]/25 rounded-md p-3 sm:p-4 flex flex-col justify-between gap-4 overflow-y-auto min-h-0 flex-1">
            <div className="space-y-4">
              {/* Skill Header & XP Readout */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#c89a4b]/20 pb-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="w-3.5 h-3.5 rounded-xs"
                      style={{ backgroundColor: selectedDef.accentHex }}
                    />
                    <h3 className="font-display text-lg font-bold text-[#f5ecd7]">
                      {selectedDef.name}
                    </h3>
                    <span className="font-mono-num text-sm font-semibold text-[#e2a94b]">
                      Lv.{selectedProg.level} / {SKILL_CONFIG.maxLevel}
                    </span>
                  </div>
                  <p className="text-xs text-[#b5ac9a]">{selectedDef.passiveDescription}</p>
                </div>

                <div className="text-right space-y-0.5 text-xs">
                  <div className="text-[#d6ceb9]">
                    累計パッシブ:{' '}
                    <strong className="font-mono-num text-[#38bdf8]">
                      {formatPassiveTotal(selectedDef.id, selectedProg.level)}
                    </strong>
                  </div>
                  <div className="font-mono-num text-[11px] text-[#a9a08d]">
                    {selectedProg.level >= SKILL_CONFIG.maxLevel
                      ? `MAX到達 (累計 ${selectedProg.totalXp} XP)`
                      : `次Lvまで ${selectedProg.xp} / ${selectedProg.xpNext} XP (累計 ${selectedProg.totalXp} XP)`}
                    {selectedDef.isCookingCurve && ' · Lv100目標 5,000 XP'}
                  </div>
                </div>
              </div>

              {/* XP Progress Bar */}
              <div className="space-y-1">
                <div className="h-2.5 bg-[#090b10] border border-[#8c7e66]/30 rounded-xs overflow-hidden">
                  <div
                    className="h-full transition-all duration-150"
                    style={{
                      width: `${xpPct}%`,
                      backgroundColor: selectedDef.accentHex,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs text-[#cbc2ae]">
                  <span>
                    未振分ポイント:{' '}
                    <strong className="font-mono-num text-[#fbbf24] text-sm">{availPts}P</strong>
                    <span className="text-[#8f8778] ml-2 font-mono-num">
                      (使用済 {spentPts} / 獲得済 {totalPts} / 上限 {SKILL_CONFIG.maxTalentPointsPerSkill})
                    </span>
                  </span>
                  <span className="text-[11px] text-[#9c9382]">
                    {selectedProg.level >= SKILL_CONFIG.maxLevel
                      ? '最大レベル到達'
                      : `次のポイント獲得: Lv.${Math.min(100, (Math.floor(selectedProg.level / 5) + 1) * 5)}`}
                  </span>
                </div>
                {hud.playMode === 'online' && (
                  <div
                    data-testid="skills-online-readonly-note"
                    className="mt-1.5 px-2.5 py-1.5 rounded bg-[#1a2232] border border-[#38bdf8]/35 text-[11px] text-[#bae6fd]"
                  >
                    オンラインモードではスキル閲覧のみ可能です（タレント習得・リセットはローカル専用）。
                  </div>
                )}
              </div>

              {/* 4 Talent Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {selectedDef.talents.map((talent) => {
                  const rank = selectedProg.talents[talent.id] ?? 0;
                  const isMax = rank >= talent.maxRank;
                  const canAlloc = hud.playMode !== 'online' && availPts > 0 && !isMax;

                  return (
                    <div
                      key={talent.id}
                      className={`p-3 rounded border flex flex-col justify-between gap-2.5 ${
                        rank > 0
                          ? 'bg-[#171d29] border-[#c89a4b]/55'
                          : 'bg-[#11151f] border-[#8c7e66]/20'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm font-semibold text-[#f5ecd7]">
                            {talent.name}
                          </span>
                          <span className="font-mono-num text-xs text-[#e2a94b]">
                            {rank} / {talent.maxRank}
                          </span>
                        </div>
                        <p className="text-xs text-[#b5ac9a] leading-relaxed">
                          {talent.description}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        {/* Rank pips */}
                        <div className="flex items-center gap-1" aria-hidden="true">
                          {Array.from({ length: talent.maxRank }).map((_, idx) => (
                            <span
                              key={idx}
                              className={`w-4 h-1.5 rounded-xs ${
                                idx < rank ? 'bg-[#e2a94b]' : 'bg-[#262d3c]'
                              }`}
                            />
                          ))}
                        </div>

                        <button
                          type="button"
                          disabled={!canAlloc}
                          onClick={() => onAllocateTalent(selectedDef.id, talent.id)}
                          className={`px-3 py-1 text-xs font-bold rounded transition-colors ${
                            canAlloc
                              ? 'bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer'
                              : 'bg-[#1d222e] text-[#968d7d] cursor-not-allowed'
                          }`}
                        >
                          {isMax ? '最大' : '+1 習得'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bottom Reset & Survival Summary Bar */}
            <div className="pt-3 border-t border-[#c89a4b]/20 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[#bdb4a0] space-x-3">
                <span>
                  満腹ボーナス閾値:{' '}
                  <strong className="font-mono-num text-[#f5ecd7]">≥ {hud.wellFedThreshold}</strong>
                </span>
                <span>·</span>
                <span>
                  空腹補正:{' '}
                  <strong
                    className={`font-mono-num ${
                      hud.hungerDamagePct > 0
                        ? 'text-[#34d399]'
                        : hud.hungerDamagePct < 0
                          ? 'text-[#f87171]'
                          : 'text-[#e7dec9]'
                    }`}
                  >
                    {hud.hungerDamagePct > 0 ? `+${hud.hungerDamagePct}%` : `${hud.hungerDamagePct}%`}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  永続最大HP:{' '}
                  <strong className="font-mono-num text-[#fbbf24]">
                    +{hud.permanentMaxHpBonus}
                  </strong>
                </span>
              </div>

              <button
                type="button"
                disabled={!canReset || hud.playMode === 'online'}
                data-testid="reset-skill-talents-btn"
                onClick={() => onResetSkillTalents(selectedDef.id)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  canReset && hud.playMode !== 'online'
                    ? 'bg-[#2b1d1a] hover:bg-[#3d2621] border-[#f87171]/60 text-[#fecaca] cursor-pointer'
                    : 'bg-[#161a24] border-[#8c7e66]/20 text-[#968d7d] cursor-not-allowed'
                }`}
              >
                {SKILL_CONFIG.talentResetCoinCost}古代コインで振り直す
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
