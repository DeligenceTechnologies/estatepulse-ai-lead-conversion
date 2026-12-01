import React from 'react';
import { Check, CircleAlert, Loader2, Sparkles } from 'lucide-react';
import { ApprovalCard } from './ApprovalCard';
import type { Feedback, RefLink } from '../../utils/assistantChatApi';
import { AnswerFeedback } from './AnswerFeedback';
import { AnswerSources } from './AnswerSources';
import { DRAFT_ID, type ChatMessage } from './AssistantProvider';
import { MemorySaved } from './MemorySaved';
import { RichText } from './RichText';

interface ChatMessagesProps {
  messages: ChatMessage[];
  busy: boolean;
  onDecide: (actionId: string, decision: 'confirm' | 'reject', count?: number) => void;
  /** The drop-down under the top bar: no avatars, tighter spacing. */
  compact?: boolean;
  /** Links for the leads the answers name. */
  refs?: Record<string, RefLink>;
  /** A thumbs up or down on a saved answer; without it no thumbs are shown. */
  onRate?: (messageId: string, feedback: Feedback | null) => Promise<boolean>;
}

/** An answer the server has saved (not the one being written, nor a question not yet sent back). */
const isSaved = (m: ChatMessage) => !m.pending && m.id !== DRAFT_ID && !m.id.startsWith('local-');

export const ChatMessages: React.FC<ChatMessagesProps> = ({ messages, busy, onDecide, compact = false, refs = {}, onRate }) => (
  <div className={compact ? 'space-y-3' : 'space-y-5'} aria-live="polite">
    {messages.map((m) => (
      <React.Fragment key={m.id}>
        {m.earlierSummarized && <SummaryLine />}
        <Message message={m} busy={busy} onDecide={onDecide} compact={compact} refs={refs} onRate={onRate} />
      </React.Fragment>
    ))}
  </div>
);

/** Where a long chat's summary ends: the assistant remembers the messages above only as its notes on them. */
const SummaryLine: React.FC = () => (
  <div role="separator" className="flex items-center gap-2 text-2xs text-slate-500">
    <span className="h-px flex-1 bg-slate-800" aria-hidden />
    The assistant keeps a summary of the messages above
    <span className="h-px flex-1 bg-slate-800" aria-hidden />
  </div>
);

const Message: React.FC<{
  message: ChatMessage;
  busy: boolean;
  onDecide: ChatMessagesProps['onDecide'];
  compact: boolean;
  refs: Record<string, RefLink>;
  onRate?: ChatMessagesProps['onRate'];
}> = ({ message, busy, onDecide, compact, refs, onRate }) => {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-emerald-800/40 bg-emerald-950/50 px-3.5 py-2.5 text-sm text-slate-100 leading-relaxed">
          {message.text}
        </p>
      </div>
    );
  }

  const thinking = message.pending && !message.text && message.actions.length === 0;
  const body = (
    <div className="min-w-0 flex-1 space-y-3">
      {message.steps && message.steps.length > 0 && (
        <ul className="space-y-1">
          {message.steps.map((s) => (
            <li key={s.id} className="flex items-center gap-1.5 text-xs text-slate-500">
              {s.ok === undefined ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
              ) : s.ok ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden />
              ) : (
                <CircleAlert className="w-3.5 h-3.5 text-rose-400" aria-hidden />
              )}
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {thinking && (
        <p className="flex items-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
          Thinking…
        </p>
      )}
      {message.text && <RichText text={message.text} refs={refs} />}
      {message.actions.map((a) => (
        <ApprovalCard key={a.id} action={a} disabled={busy} onDecide={(d, count) => onDecide(a.id, d, count)} />
      ))}
      {message.memorySaved && message.memorySaved.length > 0 && isSaved(message) && <MemorySaved items={message.memorySaved} />}
      {message.text && isSaved(message) && <AnswerSources sources={message.sources} />}
      {onRate && message.text && isSaved(message) && <AnswerFeedback feedback={message.feedback} onRate={(f) => onRate(message.id, f)} />}
    </div>
  );

  if (compact) return body;
  return (
    <div className="flex gap-3">
      <span className="w-8 h-8 shrink-0 rounded-xl bg-slate-950 border border-slate-800 text-emerald-400 flex items-center justify-center">
        <Sparkles className="w-4 h-4" aria-hidden />
      </span>
      {body}
    </div>
  );
};
