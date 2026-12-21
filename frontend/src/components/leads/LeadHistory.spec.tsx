import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HistoryItem } from '../../utils/leadHistory';
import { LeadHistoryList } from './LeadHistory';

const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');

const item = (over: Partial<HistoryItem> = {}): HistoryItem => ({
  id: 'i1',
  at: '2026-12-18T10:00:00Z',
  title: 'Text sent — step 2 of No-answer follow-up',
  detail: 'Sent because the last call was not answered (voicemail).',
  outcome: 'done',
  channel: 'sms',
  ...over,
});

describe('LeadHistoryList', () => {
  it('shows each row with its badge and why', () => {
    const out = text(renderToString(<LeadHistoryList items={[item(), item({ id: 'i2', title: 'Step 3 skipped', outcome: 'skipped', detail: null, channel: null })]} />));
    expect(out).toContain('Text sent — step 2 of No-answer follow-up');
    expect(out).toContain('Done');
    expect(out).toContain('Sent because the last call was not answered (voicemail).');
    expect(out).toContain('Step 3 skipped');
    expect(out).toContain('Skipped');
  });

  it('says so when nothing has happened yet', () => {
    expect(text(renderToString(<LeadHistoryList items={[]} />))).toContain('Nothing has happened with this lead yet.');
  });
});
