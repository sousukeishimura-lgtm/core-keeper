import React, { useEffect, useRef, useState } from 'react';
import { ONLINE_CHAT_MAX_LENGTH } from '../../shared/constants';
import type { ChatMessageEntry } from '../../shared/protocol';
import { CHAT_AUTO_FADE_MS, shouldSubmitChatEnter } from './uiPerfA11y';

interface ChatBoxProps {
  messages: ChatMessageEntry[];
  openSignal: number;
  isTouchActive?: boolean;
  onSend: (text: string) => void;
  onFocusChange?: (focused: boolean) => void;
}

export const ChatBox: React.FC<ChatBoxProps> = React.memo(({
  messages,
  openSignal,
  isTouchActive = false,
  onSend,
  onFocusChange,
}) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [logFaded, setLogFaded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);

  useEffect(() => {
    if (openSignal > 0) {
      setOpen(true);
      setLogFaded(false);
      onFocusChange?.(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [openSignal, onFocusChange]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, open]);

  // Unit 14b P5-14: Auto-fade chat log after 8 seconds of inactivity when closed
  useEffect(() => {
    if (open || messages.length === 0) {
      setLogFaded(false);
      return;
    }
    setLogFaded(false);
    const timer = window.setTimeout(() => {
      setLogFaded(true);
    }, CHAT_AUTO_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [open, messages.length]);

  const closeChat = () => {
    setOpen(false);
    isComposingRef.current = false;
    onFocusChange?.(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isComposingRef.current) return;
    const trimmed = draft.trim();
    if (trimmed) {
      onSend(trimmed);
      setDraft('');
    }
    closeChat();
    inputRef.current?.blur();
  };

  return (
    <div
      data-testid="online-chat-box"
      className={`chat-box-responsive fixed left-3 z-20 pointer-events-none flex flex-col gap-1.5 ${
        isTouchActive
          ? 'bottom-[216px] w-[228px] sm:w-[260px]'
          : 'bottom-[84px] sm:bottom-[92px] w-[260px] sm:w-[320px]'
      }`}
    >
      {(open || messages.length > 0) && (
        <div
          data-testid="chat-log-container"
          className={`chat-log-scroll rounded-md px-2.5 py-2 space-y-1 max-h-[160px] overflow-y-auto transition-opacity duration-500 ${
            open
              ? 'abyss-panel pointer-events-auto opacity-100'
              : logFaded
                ? 'bg-[#0b0e15]/40 opacity-15 pointer-events-none'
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
        <form ref={formRef} onSubmit={handleSubmit} className="pointer-events-auto flex gap-1.5">
          <input
            ref={inputRef}
            type="text"
            maxLength={ONLINE_CHAT_MAX_LENGTH}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onBlur={(e) => {
              if (e.relatedTarget && formRef.current?.contains(e.relatedTarget as Node)) {
                return;
              }
              closeChat();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setDraft('');
                closeChat();
                inputRef.current?.blur();
                return;
              }
              if (
                e.key === 'Enter' &&
                !shouldSubmitChatEnter(
                  e.key,
                  e.nativeEvent.isComposing,
                  isComposingRef.current,
                  e.keyCode,
                )
              ) {
                e.preventDefault();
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
            setLogFaded(false);
            onFocusChange?.(true);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          className="pointer-events-auto self-start px-2 py-1 text-[10px] font-medium text-[#d6ceb9] bg-[#0c1018]/75 border border-[#8c7e66]/35 rounded hover:border-[#38bdf8]/60 cursor-pointer"
        >
          チャット [Enter]
        </button>
      )}
    </div>
  );
});
