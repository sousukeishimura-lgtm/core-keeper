import React, { useRef, useState } from 'react';
import { HudSnapshot } from '../types/entity';
import { useModalFocusTrap } from './useModalFocusTrap';

export type TouchControlMode = 'auto' | 'on' | 'off';

interface PauseModalProps {
  hud: HudSnapshot;
  touchMode: TouchControlMode;
  onCycleTouchMode: () => void;
  onResume: () => void;
  onToggleHardMode: () => void;
  onSave: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onResetWorld: () => void;
  onReturnTitle: () => void;
}

const TOUCH_MODE_LABELS: Record<TouchControlMode, string> = {
  auto: '自動判定',
  on: '常時ON',
  off: 'OFF',
};

export const PauseModal: React.FC<PauseModalProps> = ({
  hud,
  touchMode,
  onCycleTouchMode,
  onResume,
  onToggleHardMode,
  onSave,
  onExport,
  onImport,
  onResetWorld,
  onReturnTitle,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onResume);
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="abyss-backdrop fixed inset-0 z-30 flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pause-title"
    >
      <div className="abyss-panel rounded-lg max-w-md w-full p-4 sm:p-5 space-y-4 max-h-[92dvh] overflow-y-auto">
        <div className="flex items-start justify-between gap-2 border-b border-[#c89a4b]/25 pb-2.5">
          <div className="space-y-0.5 min-w-0">
            <h2 id="pause-title" className="font-display text-xl sm:text-2xl font-bold text-[#f5ecd7] tracking-wide">
              一時停止
            </h2>
            <p className="text-xs text-[#b0a794] truncate">
              {hud.biomeName} · Seed <span className="font-mono-num">{hud.seed}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onResume}
            className="abyss-btn-close cursor-pointer shrink-0"
          >
            <span>閉じる</span>
            <span className="abyss-kbd">Esc</span>
          </button>
        </div>

        {/* 4 Tabular Run Stats */}
        <div className="abyss-panel-subtle rounded-md grid grid-cols-4 gap-2 px-3 py-2.5">
          <div>
            <div className="text-[10px] text-[#a9a08d]">採掘</div>
            <div className="font-mono-num text-base font-semibold text-[#f5ecd7]">{hud.tilesMined}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#a9a08d]">設置</div>
            <div className="font-mono-num text-base font-semibold text-[#f5ecd7]">{hud.blocksPlaced}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#a9a08d]">討伐</div>
            <div className="font-mono-num text-base font-semibold text-[#f87171]">{hud.enemiesDefeated}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#a9a08d]">コア</div>
            <div className="font-mono-num text-base font-semibold text-[#38bdf8]">
              {hud.socketedCores.length}/3
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onResume}
          className="w-full min-h-[42px] py-2 px-4 text-sm font-bold text-[#13110d] bg-[#e2a94b] hover:bg-[#f0be67] rounded-md cursor-pointer transition-colors"
        >
          探索に戻る (Esc)
        </button>

        {/* Section 1: Play & Input Settings */}
        <div className="space-y-2 pt-1 border-t border-[#c89a4b]/15">
          <div className="abyss-section-label">プレイ・操作設定</div>
          <button
            type="button"
            data-testid="pause-touch-mode-btn"
            onClick={onCycleTouchMode}
            className="w-full min-h-[40px] py-2 px-3 text-xs font-semibold rounded-md border bg-[#141c28] border-[#38bdf8]/45 text-[#d7e9f7] hover:bg-[#1b2738] cursor-pointer transition-colors flex items-center justify-between"
          >
            <span>タッチ操作パッド (仮想スティック)</span>
            <span className="font-mono-num font-bold text-[#7dd3fc]">
              {TOUCH_MODE_LABELS[touchMode]}
            </span>
          </button>

          {hud.playMode !== 'online' && (
            <button
              type="button"
              onClick={onToggleHardMode}
              className={`w-full min-h-[40px] py-2 px-3 text-xs font-semibold rounded-md border cursor-pointer transition-colors flex items-center justify-between ${
                hud.hardMode
                  ? 'bg-[#361717] border-[#ef4444]/60 text-[#fecaca]'
                  : 'bg-[#171c26] border-[#8c7e66]/35 text-[#d6ceb9] hover:bg-[#222938]'
              }`}
            >
              <span>ハードモード (敵HP/攻撃 2x · ボスドロップ 1.5x)</span>
              <span className="font-mono-num font-bold">{hud.hardMode ? 'ON' : 'OFF'}</span>
            </button>
          )}
        </div>

        {/* Section 2: World Management */}
        <div className="space-y-2 pt-2 border-t border-[#c89a4b]/15">
          <div className="abyss-section-label">ワールド管理</div>
          {hud.playMode === 'online' ? (
            <div className="py-2.5 px-3 rounded-md bg-[#111924] border border-[#38bdf8]/35 text-xs text-[#bae6fd] space-y-0.5">
              <div className="font-semibold">
                オンライン共有ワールド ({hud.onlinePlayerCount ?? 1}人参加中)
              </div>
              <div className="text-[#9fb3c8]">
                地形と探索者データはサーバーSQLiteへ自動保存されます。
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onSave}
                  className="py-2 px-3 text-xs sm:text-sm font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#242c3b] border border-[#8c7e66]/35 rounded-md cursor-pointer transition-colors"
                >
                  今すぐ保存
                </button>
                <button
                  type="button"
                  onClick={onExport}
                  className="py-2 px-3 text-xs sm:text-sm font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#242c3b] border border-[#8c7e66]/35 rounded-md cursor-pointer transition-colors"
                >
                  バックアップ書出
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="py-2 px-3 text-xs sm:text-sm font-medium text-[#d1cbbd] bg-[#151922] hover:bg-[#1e2431] border border-[#8c7e66]/30 rounded-md cursor-pointer transition-colors"
                >
                  セーブ復元
                </button>
                <button
                  type="button"
                  data-testid="pause-reset-world-btn"
                  onClick={() => setConfirmReset(true)}
                  className="py-2 px-3 text-xs sm:text-sm font-medium text-[#f0b4a8] bg-[#2a1818] hover:bg-[#3a2020] border border-[#a84a3e]/40 rounded-md cursor-pointer transition-colors"
                >
                  ワールド初期化
                </button>
              </div>

              {confirmReset && (
                <div
                  data-testid="pause-reset-confirm"
                  className="p-3 rounded-md bg-[#2a1414] border border-[#ef4444]/60 space-y-2"
                >
                  <p className="text-xs text-[#fecaca]">
                    現在のローカルワールドと持ち物が完全に消去されます。本当に初期化しますか？
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="pause-reset-confirm-cancel"
                      onClick={() => setConfirmReset(false)}
                      className="py-1.5 px-2 text-xs font-medium text-[#d6ceb9] bg-[#1a202b] hover:bg-[#242c3b] rounded cursor-pointer"
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      data-testid="pause-reset-confirm-exec"
                      onClick={() => {
                        setConfirmReset(false);
                        onResetWorld();
                      }}
                      className="py-1.5 px-2 text-xs font-bold text-white bg-[#dc2626] hover:bg-[#ef4444] rounded cursor-pointer"
                    >
                      本当に初期化する
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Section 3: Other */}
        <div className="space-y-1.5 pt-2 border-t border-[#c89a4b]/15">
          <div className="abyss-section-label">その他</div>
          <button
            type="button"
            data-testid="pause-return-title-btn"
            onClick={onReturnTitle}
            className="w-full py-2 px-4 text-xs font-medium text-[#b5ac9a] hover:text-[#f5ecd7] bg-[#131720] hover:bg-[#1b212e] border border-[#8c7e66]/25 rounded-md transition-colors cursor-pointer"
          >
            {hud.playMode === 'online' ? 'タイトル画面へ戻る (切断)' : 'タイトル画面へ戻る'}
          </button>

          <input
            ref={fileRef}
            type="file"
            accept=".gzip,.gz,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImport(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>
    </div>
  );
};
