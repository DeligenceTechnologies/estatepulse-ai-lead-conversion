import React from 'react';
import { Activity, BookOpen, Brain, Building2, CalendarDays, Database, MessagesSquare, Plug, Users } from 'lucide-react';
import type { AnswerSource } from '../../utils/assistantChatApi';

const ICON: Record<AnswerSource['kind'], React.ComponentType<{ className?: string }>> = {
  records: Database,
  calendar: CalendarDays,
  team: Users,
  activity: Activity,
  apps: Plug,
  help: BookOpen,
  office: Building2,
  chats: MessagesSquare,
  memory: Brain,
};

/**
 * Where an answer came from, in small labels under it: "Lead records", "Help: How do I connect a
 * calendar?", "Office knowledge: Areas served". An answer with none was written without looking
 * anything up, which is worth knowing too, so nothing is shown rather than a guess.
 */
export const AnswerSources: React.FC<{ sources?: AnswerSource[] }> = ({ sources }) => {
  if (!sources?.length) return null;
  return (
    <ul aria-label="Where this answer came from" className="flex flex-wrap items-center gap-1.5">
      {sources.map((s) => {
        const Icon = ICON[s.kind] ?? Database;
        return (
          <li
            key={s.label}
            title={s.label}
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-slate-800 bg-slate-900/60 px-2 py-0.5 text-2xs text-slate-400"
          >
            <Icon className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">{s.label}</span>
          </li>
        );
      })}
    </ul>
  );
};
