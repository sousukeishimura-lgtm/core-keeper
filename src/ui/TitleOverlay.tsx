import React, { useEffect, useRef, useState } from 'react';

interface TitleOverlayProps {
  seed: number;
  hasExistingSave: boolean;
  isTouchActive?: boolean;
  initialOnlineNickname?: string;
  onlineProfile?: string | null;
  onStart: (seed?: number) => void;
  onStartOnline: (nickname: string) => void;
  onNewWorld: (seed: number) => void;
  onImportSave: (file: File) => void;
  onModeChange?: (mode: 'online' | 'local') => void;
}

export const TitleOverlay: React.FC<TitleOverlayProps> = ({
  seed,
  hasExistingSave,
  isTouchActive = false,
  initialOnlineNickname = '',
  onlineProfile = null,
  onStart,
  onStartOnline,
  onNewWorld,
  onImportSave,
  onModeChange,
}) => {
  const [selectedMode, setSelectedMode] = useState<'online' | 'local'>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'local') return 'local';
      if (params.get('mode') === 'online' || params.get('profile')) return 'online';
    } catch {
      // Ignore URL parse issues
    }
    return 'online';
  });
  const [nicknameInput, setNicknameInput] = useState(initialOnlineNickname);
  const nicknameInitializedRef = useRef(Boolean(initialOnlineNickname));
  const [seedInput, setSeedInput] = useState(String(seed));
  const [showNewWorld, setShowNewWorld] = useState(false);
  const [confirmNewWorld, setConfirmNewWorld] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    onModeChange?.(selectedMode);
  }, [selectedMode, onModeChange]);

  useEffect(() => {
    if (!nicknameInitializedRef.current && initialOnlineNickname) {
      nicknameInitializedRef.current = true;
      setNicknameInput(initialOnlineNickname);
    }
  }, [initialOnlineNickname]);

  const handlePrimaryStart = () => {
    if (hasExistingSave) {
      onStart();
    } else {
      const parsed = parseInt(seedInput, 10);
      onStart(Number.isFinite(parsed) ? parsed : seed);
    }
  };

  const handleOnlineJoin = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    onStartOnline(nicknameInput.trim());
  };

  const executeCreateNew = () => {
    const parsed = parseInt(seedInput, 10);
    const nextSeed =
      Number.isFinite(parsed) && parsed > 0
        ? parsed
        : Math.floor(Math.random() * 89999999 + 10000000);
    setSeedInput(String(nextSeed));
    setConfirmNewWorld(false);
    onNewWorld(nextSeed);
  };

  const handleCreateNew = () => {
    if (hasExistingSave && !confirmNewWorld) {
      setConfirmNewWorld(true);
      return;
    }
    executeCreateNew();
  };

  return (
    <div
      className="fixed inset-0 z-20 flex flex-col justify-between p-5 sm:p-8 md:p-14 overflow-y-auto"
      style={{
        paddingTop: 'max(1.25rem, env(safe-area-inset-top))',
        paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))',
        background:
          'linear-gradient(90deg, rgba(8, 10, 15, 0.90) 0%, rgba(8, 10, 15, 0.62) 48%, rgba(8, 10, 15, 0.14) 100%)',
      }}
    >
      <div className="flex-1 flex items-center">
        <div className="max-w-md w-full space-y-5 sm:space-y-7">
          {/* Custom Inline SVG Title Lockup & Crest Emblem */}
          <div className="space-y-4">
            <svg
              viewBox="0 0 430 96"
              className="w-full max-w-[400px] h-auto"
              role="img"
              aria-label="Abyssal Core"
            >
              {/* Crystalline Core Emblem */}
              <g transform="translate(6, 12)">
                <polygon
                  points="36,2 64,20 64,52 36,70 8,52 8,20"
                  fill="#151b26"
                  stroke="#c89a4b"
                  strokeWidth="2.5"
                />
                <polygon
                  points="36,10 56,24 56,48 36,62 16,48 16,24"
                  fill="#0e1f2f"
                  stroke="#38bdf8"
                  strokeWidth="1.5"
                />
                <polygon points="36,18 48,36 36,54 24,36" fill="#38bdf8" />
                <polygon points="36,18 48,36 36,38" fill="#bae6fd" />
                <circle cx="36" cy="36" r="3" fill="#ffffff" />
              </g>

              {/* Title Wordmark */}
              <text
                x="86"
                y="46"
                fill="#f5ecd7"
                fontFamily="Oxanium, sans-serif"
                fontWeight="700"
                fontSize="36"
                letterSpacing="2"
              >
                ABYSSAL CORE
              </text>
              <line x1="86" y1="57" x2="416" y2="57" stroke="#c89a4b" strokeOpacity="0.55" strokeWidth="1.2" />
              <text
                x="88"
                y="78"
                fill="#d2c6ae"
                fontFamily="Noto Sans JP, sans-serif"
                fontWeight="500"
                fontSize="13.5"
                letterSpacing="1.8"
              >
                アビサル・コア — 深淵採掘サンドボックス
              </text>
            </svg>
          </div>

          {/* Mode Card: Switcher + Primary CTA + Secondary Tools */}
          <div className="abyss-panel rounded-lg p-3.5 sm:p-4 max-w-sm space-y-3.5">
            <div
              className="grid grid-cols-2 bg-[#0d1118] border border-[#8c7e66]/35 rounded-md p-1 gap-1"
              role="tablist"
              aria-label="プレイモード選択"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedMode === 'online'}
                data-testid="title-mode-online"
                onClick={() => setSelectedMode('online')}
                className={`min-h-[36px] py-1.5 px-3 text-xs sm:text-sm font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                  selectedMode === 'online'
                    ? 'bg-[#1d3448] text-[#e0f2fe] border border-[#38bdf8]/60'
                    : 'text-[#b5ac9a] hover:text-[#f5ecd7]'
                }`}
              >
                オンライン共有
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedMode === 'local'}
                data-testid="title-mode-local"
                onClick={() => setSelectedMode('local')}
                className={`min-h-[36px] py-1.5 px-3 text-xs sm:text-sm font-semibold rounded transition-colors cursor-pointer whitespace-nowrap ${
                  selectedMode === 'local'
                    ? 'bg-[#2a2216] text-[#fde68a] border border-[#e2a94b]/60'
                    : 'text-[#b5ac9a] hover:text-[#f5ecd7]'
                }`}
              >
                ローカル単体
              </button>
            </div>

            {selectedMode === 'online' ? (
              <form onSubmit={handleOnlineJoin} className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor="online-nickname" className="text-xs text-[#d6ceb9] font-medium">
                      ニックネーム
                    </label>
                    <span className="text-[10px] font-mono-num text-[#7dd3fc]">
                      {onlineProfile ? `profile: ${onlineProfile}` : '自動再接続対応'}
                    </span>
                  </div>
                  <input
                    id="online-nickname"
                    data-testid="online-nickname-input"
                    type="text"
                    maxLength={20}
                    value={nicknameInput}
                    onChange={(e) => {
                      nicknameInitializedRef.current = true;
                      setNicknameInput(e.target.value);
                    }}
                    placeholder="探索者名を入力 (空欄で自動)"
                    className="w-full min-h-[42px] px-3 py-2 text-sm bg-[#0b0f16] text-[#f5ecd7] placeholder-[#7d7669] border border-[#8c7e66]/45 rounded-md focus:outline-none focus:border-[#38bdf8]"
                  />
                </div>

                <button
                  type="submit"
                  data-testid="online-join-btn"
                  data-start="true"
                  className="w-full min-h-[46px] py-3 px-6 text-base font-bold tracking-wide text-[#08131d] bg-[#38bdf8] hover:bg-[#7dd3fc] active:translate-y-px transition-all rounded-md border border-[#bae6fd] shadow-lg cursor-pointer whitespace-nowrap"
                >
                  共有ワールドへ参加
                </button>

                <p className="text-[11px] text-[#8f99a8] leading-relaxed border-t border-[#8c7e66]/20 pt-2">
                  サーバー常駐SQLiteに自動保存。別タブに{' '}
                  <span className="font-mono-num text-[#b8c4d4]">?profile=sub</span>{' '}
                  で2窓同時接続できます。
                </p>
              </form>
            ) : (
              /* Local Single-Player Controls */
              <div className="space-y-3">
                <button
                  type="button"
                  data-testid="local-start-btn"
                  data-start="true"
                  onClick={handlePrimaryStart}
                  className="w-full min-h-[46px] py-3 px-6 text-base font-bold tracking-wide text-[#13110d] bg-[#e2a94b] hover:bg-[#f0be67] active:translate-y-px transition-all rounded-md border border-[#f8d794] shadow-lg cursor-pointer whitespace-nowrap"
                >
                  {hasExistingSave ? '探索を再開する' : '探索を開始する'}
                </button>

                <div className="space-y-1.5 pt-2 border-t border-[#c89a4b]/20">
                  <div className="abyss-section-label">ワールドツール</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewWorld((v) => !v)}
                      className="min-h-[38px] py-1.5 px-2.5 text-xs font-medium text-[#e7e2d5] bg-[#1a1f29] hover:bg-[#242b38] border border-[#c89a4b]/35 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {showNewWorld ? 'シード設定を閉じる' : '新規ワールド生成'}
                    </button>

                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[38px] py-1.5 px-2.5 text-xs font-medium text-[#d1cbbd] bg-[#141820] hover:bg-[#1e2430] border border-[#8c7e66]/35 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      セーブ読込 (.gzip)
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".gzip,.gz,.json"
                    className="hidden"
                    aria-label="セーブファイルを選択"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) onImportSave(file);
                      e.target.value = '';
                    }}
                  />
                </div>

                {showNewWorld && (
                  <div className="abyss-panel-subtle rounded-md p-3 space-y-2.5">
                    <label className="block space-y-1">
                      <span className="text-xs text-[#c2b8a3]">ワールドシード値</span>
                      <div className="flex gap-2">
                        <input
                          type="number"
                          value={seedInput}
                          onChange={(e) => setSeedInput(e.target.value)}
                          className="flex-1 px-2.5 py-1.5 text-sm font-mono-num bg-[#0b0e14] text-[#f5ecd7] border border-[#8c7e66]/45 rounded focus:outline-none focus:border-[#e2a94b]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setSeedInput(String(Math.floor(Math.random() * 89999999 + 10000000)))
                          }
                          className="px-2.5 py-1.5 text-xs text-[#d6ceb9] bg-[#1f2532] hover:bg-[#2a3142] border border-[#8c7e66]/35 rounded cursor-pointer whitespace-nowrap"
                        >
                          乱数
                        </button>
                      </div>
                    </label>
                    {confirmNewWorld ? (
                      <div
                        data-testid="title-new-world-confirm"
                        className="p-2.5 rounded bg-[#2a1414] border border-[#ef4444]/60 space-y-2"
                      >
                        <p className="text-xs text-[#fecaca]">
                          既存セーブを上書きして新規ワールドを作成しますか？
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmNewWorld(false)}
                            className="py-1.5 px-2 text-xs font-medium text-[#d6ceb9] bg-[#1a202b] hover:bg-[#242c3b] rounded cursor-pointer"
                          >
                            キャンセル
                          </button>
                          <button
                            type="button"
                            onClick={executeCreateNew}
                            className="py-1.5 px-2 text-xs font-bold text-white bg-[#dc2626] hover:bg-[#ef4444] rounded cursor-pointer"
                          >
                            上書き作成
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCreateNew}
                        className="w-full py-2 px-4 text-xs font-semibold text-[#f5ecd7] bg-[#2a394a] hover:bg-[#35495e] border border-[#38bdf8]/45 rounded cursor-pointer whitespace-nowrap"
                      >
                        このシードで新規作成
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Single flat borderless control hint in bottom safe margin */}
      <div className="text-[11px] sm:text-xs text-[#b5ac9a] tracking-wide pt-3">
        {isTouchActive
          ? '左スティック 移動 · 右ボタン 長押し採掘/ドラッグ照準 · サブボタン 設置/調べる · 直接タップ操作対応'
          : 'WASD / 矢印 移動 · 左クリック 採掘 · 右クリック / E 設置 · 1-0 ホットバー · Esc ポーズ'}
      </div>
    </div>
  );
};
