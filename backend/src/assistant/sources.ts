import type { StoredBlock } from './providers/model-provider';

/**
 * Where an answer came from, shown under it as small labels ("Lead records · Office knowledge: Areas
 * served"), so the person can tell a looked-up answer from one that should be checked. Worked out
 * from the read tools the turn ran and the office facts the answer cites: no extra model call.
 */
export interface AnswerSource {
  kind: 'records' | 'calendar' | 'team' | 'activity' | 'apps' | 'help' | 'office' | 'chats' | 'memory';
  label: string;
}

/** The read tools, by what they read. Writes are not sources: their cards already show what changed. */
const TOOL_SOURCE: Record<string, AnswerSource> = {
  lead_search: { kind: 'records', label: 'Lead records' },
  lead_get: { kind: 'records', label: 'Lead records' },
  lead_stats: { kind: 'records', label: 'Lead records' },
  lead_timeline: { kind: 'records', label: 'Lead history' },
  lead_messages: { kind: 'records', label: 'Text history' },
  call_list: { kind: 'records', label: 'Call history' },
  call_get: { kind: 'records', label: 'Call history' },
  meeting_list: { kind: 'calendar', label: 'Calendar' },
  meeting_slots: { kind: 'calendar', label: 'Calendar' },
  sequence_list: { kind: 'records', label: 'Sequences' },
  team_list: { kind: 'team', label: 'Team' },
  activity_feed: { kind: 'activity', label: 'Office activity' },
  integration_status: { kind: 'apps', label: 'Connected apps' },
  recent_chats: { kind: 'chats', label: 'Your earlier chats' },
};

const AS_OF = /^As of \S+: /;

/** The help articles a help_search result returned, by title. A cut-off or odd result gives none. */
function helpTitles(content: string): string[] {
  try {
    const parsed = JSON.parse(content.replace(AS_OF, '')) as { articles?: { title?: unknown }[] };
    return (parsed.articles ?? []).map((a) => a.title).filter((t): t is string => typeof t === 'string');
  } catch {
    return [];
  }
}

/**
 * The sources of one turn, gathered message by message: tool calls from the model's turns, their
 * results from the turns that answer them. Start a new one at each message the person typed.
 */
export class TurnSources {
  private readonly calls = new Map<string, string>();
  private readonly found = new Map<string, AnswerSource>();

  add(content: readonly StoredBlock[]): void {
    for (const block of content) {
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') this.calls.set(block.id, block.name);
      if (block.type !== 'tool_result' || block.is_error) continue;
      const tool = this.calls.get(String(block.tool_use_id));
      if (tool === 'help_search') {
        for (const title of helpTitles(String(block.content ?? ''))) this.keep({ kind: 'help', label: `Help: ${title}` });
      } else if (tool && TOOL_SOURCE[tool]) {
        this.keep(TOOL_SOURCE[tool]);
      }
    }
  }

  /** The sources so far, plus the office facts and the user's own memory items an answer cites, in the order first used. */
  list(officeFacts: readonly { title: string }[] = [], memories: readonly { text: string }[] = []): AnswerSource[] {
    const all = new Map(this.found);
    for (const f of officeFacts) {
      const label = `Office knowledge: ${f.title}`;
      if (!all.has(label)) all.set(label, { kind: 'office', label });
    }
    for (const m of memories) {
      const label = `Your memory: ${m.text}`;
      if (!all.has(label)) all.set(label, { kind: 'memory', label });
    }
    return [...all.values()];
  }

  private keep(source: AnswerSource): void {
    if (!this.found.has(source.label)) this.found.set(source.label, source);
  }
}
