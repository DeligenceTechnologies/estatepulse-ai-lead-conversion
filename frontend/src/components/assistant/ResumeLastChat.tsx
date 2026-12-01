import React from 'react';
import { History } from 'lucide-react';
import type { LastChat } from './AssistantProvider';

/**
 * On an empty chat that started because the last one was left idle: one link to carry on there.
 * The old chat is also under past chats; this saves looking for it.
 */
export const ResumeLastChat: React.FC<{ chat: LastChat | null; onResume: () => void; disabled?: boolean }> = ({ chat, onResume, disabled }) => {
  if (!chat) return null;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onResume}
      className="cursor-pointer inline-flex max-w-full items-center gap-1.5 text-xs text-slate-400 hover:text-emerald-300 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <History className="w-3.5 h-3.5 shrink-0" aria-hidden />
      <span className="truncate">{chat.title ? `Continue your last chat: ${chat.title}` : 'Continue your last chat'}</span>
    </button>
  );
};
