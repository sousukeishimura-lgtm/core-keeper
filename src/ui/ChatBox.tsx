import React, { useEffect, useRef, useState } from 'react';
import { ONLINE_CHAT_MAX_LENGTH } from '../../shared/constants';
import type { ChatMessageEntry } from '../../shared/protocol';

interface ChatBoxProps {
  messages: ChatMessageEntry[];
  openSignal: number;
  isTouchActive?: boolean;
  onSend: (text: string) => void;
}

export const ChatBox: React.FC<ChatBoxProps> = ({
  messages,
  openSignal,
  isTouchActive = false,
  onSend,
}) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openSignal > 0) {
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [openSignal]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (trimmed) {
      onSend(trimmed);
      setDraft('');
    }
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div
      data-testid="online-chat-box"
      className={`fixed left-3 z-20 pointer-events-none flex flex-col gap-1.5 ${
        isTouchActive
          ? 'bottom-[216px] w-[228px] sm:w-[260px]'
          : 'bottom-[84px] sm:bottom-[92px] w-[260px] sm:w-[320px]'
      }`}
    >
      {(open || messages.length > 0) && (
        <div
          className={`rounded-md px-2.5 py-2 space-y-1 max-h-[160px] overflow-y-auto transition-opacity ${
            open
              ? 'abyss-panel pointer-events-auto opacity-100'
              : 'bg-[#0b0e15]/60 opacity-85'
          }`}
        >
          {(open ? messages : messages.slice(-4)).map((m) => (
            <div key={m.id} className="text-[11px] leading-snug break-words">
              <span
                className="font-semibold mr-1.5"
                style={{ color: m.isSystem ? '#7dd3fc' : m.color }}
              >
                {m.isSystem ? '[SYS]' : `${m.nickname}:`}
              </span>
              <span className={m.isSystem ? 'text-[#bae6fd]' : 'text-[#f5ecd7]'}>{m.text}</span>
            </div>
          ))}
          <div ref={listEndRef} />
        </div>
      )}

      {open ? (
        <form onSubmit={handleSubmit} className="pointer-events-auto flex gap-1.5">
          <input
            ref={inputRef}
            type="text"
            maxLength={ONLINE_CHAT_MAX_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setOpen(false);
                setDraft('');
                inputRef.current?.blur();
              }
            }}
            placeholder="チャットを入力 (Enter送信 / Esc閉じる)"
            className="flex-1 min-h-[34px] px-2.5 text-xs bg-[#0c1018]/95 text-[#f5ecd7] border border-[#38bdf8]/60 rounded focus:outline-none"
          />
          <button
            type="submit"
            className="px-2.5 text-xs font-bold bg-[#38bdf8] text-[#08131d] rounded cursor-pointer"
          >
            送信
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          className="pointer-events-auto self-start px-2 py-1 text-[10px] font-medium text-[#d6ceb9] bg-[#0c1018]/75 border border-[#8c7e66]/35 rounded hover:border-[#38bdf8]/60 cursor-pointer"
        >
          チャット [Enter]
        </button>
      )}
    </div>
  );
};
