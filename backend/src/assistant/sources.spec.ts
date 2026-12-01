import { describe, expect, it } from 'vitest';
import type { StoredBlock } from './providers/model-provider';
import { TurnSources } from './sources';

const use = (id: string, name: string): StoredBlock => ({ type: 'tool_use', id, name, input: {} });
const result = (id: string, content: string, isError = false): StoredBlock => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });

describe('TurnSources', () => {
  it('names what the read tools of the turn looked at, once each, in the order used', () => {
    const t = new TurnSources();
    t.add([use('a', 'lead_search'), use('b', 'meeting_list')]);
    t.add([result('a', 'As of 2026-11-30T09:41Z: {"match":"one"}'), result('b', 'As of 2026-11-30T09:41Z: []')]);
    t.add([use('c', 'lead_get')]);
    t.add([result('c', 'As of 2026-11-30T09:42Z: {}')]);
    expect(t.list().map((s) => s.label)).toEqual(['Lead records', 'Calendar']);
  });

  it('leaves out a tool that failed and a write, whose card already shows what changed', () => {
    const t = new TurnSources();
    t.add([use('a', 'lead_search'), use('b', 'outreach_pause')]);
    t.add([result('a', 'NOT_FOUND', true), result('b', 'As of 2026-11-30T09:41Z: {"paused":true}')]);
    expect(t.list()).toEqual([]);
  });

  it('names each help article a search returned, and survives a cut-off result', () => {
    const t = new TurnSources();
    t.add([use('a', 'help_search'), use('b', 'help_search')]);
    t.add([
      result('a', 'As of 2026-11-30T09:41Z: {"articles":[{"title":"How do I connect a calendar?"},{"title":"How do I change the AI voice?"}]}'),
      result('b', 'As of 2026-11-30T09:41Z: {"articles":[{"title":"Cut o'),
    ]);
    expect(t.list().map((s) => s.label)).toEqual(['Help: How do I connect a calendar?', 'Help: How do I change the AI voice?']);
  });

  it('names earlier chats when the answer came from them', () => {
    const t = new TurnSources();
    t.add([use('a', 'recent_chats')]);
    t.add([result('a', 'As of 2026-12-01T09:41Z: {"chats":[]}')]);
    expect(t.list()).toEqual([{ kind: 'chats', label: 'Your earlier chats' }]);
  });

  it('adds the office facts the answer cites', () => {
    const t = new TurnSources();
    expect(t.list([{ title: 'Areas served' }, { title: 'Areas served' }])).toEqual([{ kind: 'office', label: 'Office knowledge: Areas served' }]);
  });
});
