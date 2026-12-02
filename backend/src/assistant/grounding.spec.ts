import { describe, expect, it } from 'vitest';
import { checkGrounding, evidenceOf, indexEvidence } from './grounding';
import type { StoredMessage } from './providers/model-provider';

const NOW = new Date('2026-12-02T05:00:00.000Z');
const CONTEXT = `<context>\nNow: ${NOW.toISOString()} (user's time zone: America/Chicago)\nUser: Adam Reyes (U1)\n</context>\nTell me about Kevin Brown.`;
const KEVIN = {
  ref: 'L1',
  name: 'Kevin Brown',
  phone: '+15125550107',
  status: 'engaged',
  budget: { min: 400000, max: 500000 },
  callbackAt: '2026-12-05T05:24:00.000Z',
  teamNotes: [{ by: 'Adam Reyes', text: 'Prefers texts after 5pm.' }],
};

const chat = (...results: unknown[]): StoredMessage[] => [
  { role: 'user', content: [{ type: 'text', text: CONTEXT }] },
  { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'lead_get', input: { lead: 'L1' } }] },
  { role: 'user', content: results.map((r, i) => ({ type: 'tool_result', tool_use_id: `t${i + 1}`, content: `As of 2026-12-02T05:00Z: ${JSON.stringify(r)}` })) },
];

const check = (answer: string, messages: StoredMessage[] = chat(KEVIN), refs = [{ ref: 'L1', name: 'Kevin Brown' }]) =>
  checkGrounding(answer, indexEvidence(evidenceOf(messages), NOW), refs);

describe('the grounding check', () => {
  it('supports what the tool results say, with times and dates turned into the user time zone', () => {
    const g = check(
      'Kevin Brown [L1] is engaged. Budget $400K–$500,000. Phone 512-555-0107. Callback set for Dec 4 at 11:24 PM (your time). Best after 5 PM.',
    );
    expect(g.unsupported).toEqual([]);
    expect(g.checked).toBeGreaterThanOrEqual(7);
  });

  it('flags a number, a phone, a time, a date and a status nothing in the input says', () => {
    const g = check('Kevin Brown [L1] is appointment booked. Budget $450,000. Call 512-555-0199 on Dec 20 at 3:15 PM.');
    expect(g.unsupported.map((c) => c.kind).sort()).toEqual(['date', 'number', 'phone', 'status', 'time']);
  });

  it('flags a lead ref put after the wrong name', () => {
    const g = check('Maria Lopez [L1] is engaged.');
    expect(g.unsupported).toEqual([{ kind: 'name', text: 'maria lopez [L1] (is Kevin Brown)' }]);
    expect(check('Kevin [L1] is engaged.').unsupported).toEqual([]);
  });

  it('counts the items a result listed, so "3 hot leads" is supported and "5" is not', () => {
    const list = chat({ total: 3, leads: [{ ref: 'L1' }, { ref: 'L2' }, { ref: 'L3' }] });
    expect(check('You have 3 hot leads.', list, []).unsupported).toEqual([]);
    expect(check('You have 7 hot leads.', list, []).unsupported).toEqual([{ kind: 'number', text: '7' }]);
  });

  it('does not count list numbers, ordinals or refs as claims', () => {
    expect(check('1. Kevin Brown [L1]\n2. Kevin again [L1]\nHe is 1st in line.').unsupported).toEqual([]);
  });

  it('never treats its own earlier answer as evidence, but does trust the notes that replace a long chat', () => {
    const earlier: StoredMessage[] = [
      { role: 'user', content: [{ type: 'text', text: CONTEXT }] },
      { role: 'assistant', content: [{ type: 'text', text: 'His budget is $999,000.' }] },
      { role: 'user', content: [{ type: 'text', text: 'And his budget again?' }] },
    ];
    expect(check('$999,000.', earlier, []).unsupported).toEqual([{ kind: 'number', text: '$999,000' }]);

    const notes: StoredMessage[] = [
      { role: 'user', content: [{ type: 'text', text: '<earlier_conversation>\nThis chat is long…\n</earlier_conversation>' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Notes: Kevin [L1] budget $999,000.' }] },
      { role: 'user', content: [{ type: 'text', text: CONTEXT }] },
    ];
    expect(check('$999,000.', notes, []).unsupported).toEqual([]);
  });

  it('accepts what the user typed, and office hours written as 24-hour times', () => {
    const typed: StoredMessage[] = [
      { role: 'user', content: [{ type: 'text', text: `${CONTEXT}\nText him that the price is $725,000 and we open at 09:00.` }] },
    ];
    expect(check('Draft: "Hi Kevin, the price is $725K and we open at 9 AM."', typed, []).unsupported).toEqual([]);
  });

  it('accepts a date a few days from now worked out from the context', () => {
    expect(check('Tomorrow is Dec 2, and Friday is Dec 4.', chat(KEVIN), []).unsupported).toEqual([]);
  });
});

describe('what the grounding check leaves alone (from the 2026-12-02 eval run)', () => {
  it('a time window offered or searched: "last 7 days", "within 10 minutes", "14 din"', () => {
    expect(check('Want new leads from the last 7 days, or within 10 minutes of a school? Ya 14 din pehle tak dekhun?', chat(KEVIN), []).unsupported).toEqual([]);
  });

  it('a status named as an option, not said of a lead', () => {
    expect(check('I can pull leads by status: appointment requested or appointment booked.', chat(KEVIN), []).unsupported).toEqual([]);
    expect(check('Kevin Brown [L1] — appointment booked.').unsupported).toEqual([{ kind: 'status', text: 'appointment booked' }]);
  });

  it("a total of the answer's own counts, but not a total that does not add up", () => {
    const counts = chat({ total: 6, leads: [] }, { total: 3, leads: [] }, { total: 11, leads: [] });
    expect(check('- New: 6\n- Contacting: 3\n- Engaged: 11\n\nTotal: 20', counts, []).unsupported).toEqual([]);
    expect(check('- New: 6\n- Contacting: 3\n- Engaged: 11\n\nTotal: 25', counts, []).unsupported).toEqual([{ kind: 'number', text: '25' }]);
  });
});
