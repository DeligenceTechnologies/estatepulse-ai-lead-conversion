import type { ActionView } from '@/assistant/assistant-thread.service';
import type { RefLink } from '@/assistant/assistant-ref.service';
import { TYPED_CONFIRM_ABOVE } from '@/assistant/tools/bulk';
import { esc } from '../alerts/slack-messages';

/** Slack's limit for one section block's text. */
const SECTION_LIMIT = 3000;
/** Slack allows 50 blocks in a message; the answer gets most, the cards the rest. */
const MAX_ANSWER_BLOCKS = 40;

export const CONFIRM_ACTION_ID = 'assistant_confirm';
export const REJECT_ACTION_ID = 'assistant_reject';
export const ACTION_BLOCK_PREFIX = 'assistant_action:';

const REF_TOKEN = /\[([LUCMSTOPR][1-9]\d{0,5})\]/g;

/**
 * The assistant's answer (the same markdown the app shows) as Slack mrkdwn. A lead the answer
 * names ("Maria Lopez [L1]") becomes a link to it in RealtyVA; any other ref is dropped, as the
 * app does. Everything is escaped first, so nothing in an answer can ping a channel or a person.
 */
export function toMrkdwn(markdown: string, refs: Record<string, RefLink>, appUrl?: string): string {
  return markdown
    .split('\n')
    .map((raw) => {
      // "**Maria Lopez [L1]**" reads as "**Maria Lopez** [L1]", as in the app.
      let line = esc(raw.replace(/\*\*([^*]*?)\s?\[([LUCMSTOPR][1-9]\d{0,5})\]\*\*/g, '**$1** [$2]'));
      line = line.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => `<${url}|${label}>`);
      line = linkRefs(line, refs, appUrl);
      line = line.replace(/\*\*([^*]+)\*\*/g, '*$1*');
      line = line.replace(/^#{1,6}\s+(.+)$/, '*$1*');
      line = line.replace(/^(\s*)[-*]\s+/, '$1• ');
      return line;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function linkRefs(line: string, refs: Record<string, RefLink>, appUrl?: string): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(REF_TOKEN)) {
    // The space before a ref goes with it.
    const before = line.slice(last, m.index).replace(/\s+$/, '');
    last = m.index! + m[0].length;
    const link = refs[m[1]];
    const url = link && appUrl ? `${appUrl}/leads?lead=${encodeURIComponent(link.id)}` : null;
    if (!link || !url) {
      out += before;
      continue;
    }
    const name = esc(link.name);
    const hit = [`**${name}**`, name].find((w) => before.toLowerCase().endsWith(w.toLowerCase()));
    if (!hit) {
      out += `${before} <${url}|↗>`;
      continue;
    }
    const start = before.length - hit.length;
    const bold = hit.startsWith('**');
    const label = before.slice(start + (bold ? 2 : 0), before.length - (bold ? 2 : 0));
    out += `${before.slice(0, start)}${bold ? `*<${url}|${label}>*` : `<${url}|${label}>`}`;
  }
  return out + line.slice(last);
}

/** Section blocks for a long answer, split at line breaks under Slack's limit. */
export function answerBlocks(mrkdwn: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  let chunk = '';
  for (const line of mrkdwn.split('\n')) {
    const next = chunk ? `${chunk}\n${line}` : line;
    if (next.length > SECTION_LIMIT && chunk) {
      blocks.push(section(chunk));
      chunk = line.slice(0, SECTION_LIMIT);
    } else {
      chunk = next.slice(0, SECTION_LIMIT);
    }
  }
  if (chunk.trim()) blocks.push(section(chunk));
  return blocks.slice(0, MAX_ANSWER_BLOCKS);
}

/**
 * A card the assistant wants approved: what it will do, then Approve and Cancel. A bulk card above
 * TYPED_CONFIRM_ABOVE leads is approved in the app (the count is typed there); Slack can cancel it.
 */
export function actionCardBlocks(action: ActionView, chatUrl?: string): Record<string, unknown>[] {
  const lines = [`*${esc(action.title)}*`];
  if (action.summary) lines.push(esc(action.summary));
  for (const c of (action.changes ?? []).slice(0, 10)) {
    lines.push(`• ${esc(c.field)}: ${c.from ? `${esc(c.from)} → ` : ''}${esc(c.to ?? 'none')}`);
  }
  if (action.bulk) {
    const sample = action.bulk.sample?.length ? `: ${action.bulk.sample.slice(0, 5).map(esc).join(', ')}${action.bulk.total > 5 ? '…' : ''}` : '';
    lines.push(`${action.bulk.total} lead${action.bulk.total === 1 ? '' : 's'}${sample}`);
  }
  const big = Boolean(action.bulk && action.bulk.total > TYPED_CONFIRM_ABOVE);
  const elements = big
    ? [
        ...(chatUrl ? [{ type: 'button', text: { type: 'plain_text', text: 'Approve in RealtyVA' }, url: chatUrl, action_id: 'open_in_realtyva' }] : []),
        { type: 'button', text: { type: 'plain_text', text: 'Cancel' }, action_id: REJECT_ACTION_ID, value: action.id },
      ]
    : [
        { type: 'button', style: 'primary', text: { type: 'plain_text', text: 'Approve' }, action_id: CONFIRM_ACTION_ID, value: action.id },
        { type: 'button', text: { type: 'plain_text', text: 'Cancel' }, action_id: REJECT_ACTION_ID, value: action.id },
      ];
  if (big) lines.push(`_More than ${TYPED_CONFIRM_ABOVE} leads: approve it in RealtyVA, where you type the number of leads._`);
  return [section(lines.join('\n').slice(0, SECTION_LIMIT)), { type: 'actions', block_id: `${ACTION_BLOCK_PREFIX}${action.id}`, elements }];
}

/** The card after a click: its buttons replaced by what happened. */
export function decidedBlocks(blocks: Record<string, unknown>[], actionId: string, note: string): Record<string, unknown>[] {
  return blocks.map((b) =>
    b.type === 'actions' && b.block_id === `${ACTION_BLOCK_PREFIX}${actionId}` ? { type: 'context', elements: [{ type: 'mrkdwn', text: note }] } : b,
  );
}

export function section(text: string): Record<string, unknown> {
  return { type: 'section', text: { type: 'mrkdwn', text } };
}

export function context(text: string): Record<string, unknown> {
  return { type: 'context', elements: [{ type: 'mrkdwn', text }] };
}
