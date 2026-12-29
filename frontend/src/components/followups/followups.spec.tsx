import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SEQUENCE_PRESETS } from '../../utils/journey';
import { fromFriendly, insertAt, toFriendly, unknownFields } from '../../utils/messageFields';
import { OFFERED_SITUATIONS, missedTextFor, newStep, presetFor, type EditorStep } from '../../utils/sequenceEditor';
import { StartScreen } from './StartScreen';
import { StepCard, stepSummary, voicemailSentence, type StepCardProps } from './StepCard';
import { startTodayLabel } from './LaunchDialog';
import { JourneyView } from './EnrollmentDrawer';
import type { EnrollmentJourney } from '../../utils/sequencesApi';

const noop = () => undefined;
// React separates adjacent text with <!-- -->, which is no space on screen.
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('start page', () => {
  it('offers start from scratch first, then a playbook for each of the five lead categories', () => {
    expect(OFFERED_SITUATIONS.map((t) => t.label)).toEqual(['No response', 'Warm lead', 'Cold lead', 'Asked for a callback', 'Canceled meeting']);
    for (const t of OFFERED_SITUATIONS) expect(presetFor(t.value), t.label).toBeDefined();
    const out = text(renderToString(<StartScreen onStart={noop} />));
    expect(out).toContain('How do you want to follow up?');
    expect(out).toContain('Start fresh or pick a proven playbook. You can change everything after.');
    expect(out.indexOf('Start from scratch')).toBeLessThan(out.indexOf('Or start from a playbook'));
    for (const p of SEQUENCE_PRESETS) expect(out).toContain(p.name);
    expect(out).toContain('Day 1 · Call Day 1 · Text if missed Day 3 · Call Day 7 · Text');
  });
});

describe('step card', () => {
  const props = (step: EditorStep, extra: Partial<StepCardProps> = {}): StepCardProps => ({
    step,
    open: false,
    problem: null,
    brokerage: 'Oakville Homes',
    voicemail: { detect: true, enabled: true } as StepCardProps['voicemail'],
    canAddMissed: true,
    onToggle: noop,
    onChange: noop,
    onDay: noop,
    onAddMissed: noop,
    onDelete: noop,
    onDone: noop,
    ...extra,
  });
  const call = { ...newStep('voice', []), voicePrompt: '' };
  const missed = missedTextFor(call);

  it('closed: the type, and one line of what it says, filled in for the sample lead', () => {
    expect(text(renderToString(<StepCard {...props(call)} />))).toContain('Call AI call Uses your AI agent script. Leaves a voicemail if no one answers.');
    const out = text(renderToString(<StepCard {...props(missed, { prev: call })} />));
    expect(out).toContain("Text Text message “Hi Sam, it's Oakville Homes. I just tried to call you.");
    expect(out).not.toContain('Send on Day');
  });

  it('a text, open: its day, the missed-call box, the message with {details}, and what Sam sees', () => {
    const out = text(renderToString(<StepCard {...props(missed, { prev: call, open: true })} />));
    expect(out).toContain('Send on Day');
    expect(out).toContain('Only if the call was missed');
    expect(out).toContain("Hi {First name}, it's {Brokerage}.");
    expect(out).toContain('+ First name + Brokerage + Area');
    expect(out).toContain('What Sam sees');
    expect(out).toContain('Delete Done');
    expect(out).not.toContain('Text them if they don’t pick up');
  });

  it('a plain text has no missed-call box', () => {
    const plain = { ...newStep('sms', []), messageTemplate: 'Hello' };
    expect(text(renderToString(<StepCard {...props(plain, { open: true })} />))).not.toContain('Only if the call was missed');
  });

  it('a call, open: a note for the AI, voicemail, the missed-call shortcut, and what the AI does', () => {
    const out = text(renderToString(<StepCard {...props({ ...call, voicePrompt: 'Second try.' }, { open: true })} />));
    expect(out).toContain('Anything special for the AI on this call? (optional)');
    expect(out).toContain('If voicemail picks up');
    expect(out).toContain('+ Text them if they don’t pick up');
    expect(out).toContain('What the AI does Calls Sam using your Call Assistant instructions, plus: Second try.');
    expect(text(renderToString(<StepCard {...props(call, { open: true, canAddMissed: false })} />))).not.toContain('Text them if they don’t pick up');
  });

  it('shows what to fix, on the closed row and in the open editor', () => {
    const empty = newStep('sms', []);
    expect(text(renderToString(<StepCard {...props(empty, { problem: 'Write the text this step sends.' })} />))).toContain('Write a message… Write the text this step sends.');
    expect(renderToString(<StepCard {...props(empty, { open: true, problem: 'Write the text this step sends.' })} />)).toContain('role="alert"');
  });

  it('says what a call does on voicemail, from the step or the office setting', () => {
    expect(voicemailSentence('leave', { detect: true, enabled: false } as StepCardProps['voicemail'])).toBe('Leaves a voicemail if no one answers.');
    expect(voicemailSentence('default', { detect: true, enabled: false } as StepCardProps['voicemail'])).toBe('Leaves no voicemail.');
    expect(voicemailSentence('default', null)).toBe('Voicemail as in your Call Assistant settings.');
    expect(voicemailSentence('leave', { detect: false, enabled: true } as StepCardProps['voicemail'])).toBeNull();
    expect(stepSummary({ ...call, voicePrompt: 'Ask about the open house.' }, 'X', null)).toBe('Ask about the open house.');
  });
});

describe('launch dialog', () => {
  it('offers to start today’s matching leads only when there are some, and says the cap', () => {
    expect(startTodayLabel(null)).toEqual({ text: 'Also start the leads that match today', available: false });
    expect(startTodayLabel({ byTrigger: {}, total: 0, cap: 500 }).available).toBe(false);
    expect(startTodayLabel({ byTrigger: {}, total: 1, cap: 500 }).text).toBe('Also start the 1 lead that matches today');
    expect(startTodayLabel({ byTrigger: {}, total: 14, cap: 500 }).text).toBe('Also start the 14 leads that match today');
    expect(startTodayLabel({ byTrigger: {}, total: 812, cap: 500 }).text).toBe('Also start the first 500 of the 812 leads that match today');
  });
});

describe('message details', () => {
  it('reads {{keys}} as {Labels} and saves them back, leaving anything else as written', () => {
    const saved = "Hi {{firstName}}, it's {{ brokerage }} in {{location}}. {{agent}}";
    expect(toFriendly(saved)).toBe("Hi {First name}, it's {Brokerage} in {Area}. {{agent}}");
    expect(fromFriendly(toFriendly(saved))).toBe("Hi {{firstName}}, it's {{brokerage}} in {{location}}. {{agent}}");
    expect(fromFriendly('Hi {first  name}!')).toBe('Hi {{firstName}}!');
  });

  it('names {words} that are not a detail we fill in', () => {
    expect(unknownFields('Hi {{firstName}} {Agent} and {Agent} {Area}')).toEqual(['Agent']);
    expect(unknownFields('Hi {{agent}}')).toEqual([]);
  });

  it('puts a detail where the cursor is, with a space when it would run into a word', () => {
    expect(insertAt('Hi', '{First name}', 2, 2)).toEqual({ text: 'Hi {First name}', caret: 15 });
    expect(insertAt('Hi ', '{First name}', 3, 3)).toEqual({ text: 'Hi {First name}', caret: 15 });
  });
});

describe('a lead\'s step panel', () => {
  const NOW = Date.parse('2026-12-23T08:00:00Z');
  const enrollment = {
    id: 'e1', leadId: 'l1', leadName: 'Riya Dummy', leadPhone: '+13125550160', temperature: null, sequenceCode: 'A', sequenceName: '[Test] A',
    currentStep: 2, status: 'active', nextActionAt: '2026-12-25T07:00:00Z', enrolledAt: '2026-12-23T07:00:00Z', stoppedReason: null, lastError: null,
    enrolledBy: 'manual', phase: 'blocked' as const, blockedReason: 'Waiting for the AI assistant: attach one in Call Assistant',
  };
  const journey: EnrollmentJourney = {
    enrollment,
    sequence: { id: 'q1', name: '[Test] A', status: 'active' },
    steps: [
      { index: 1, id: 's1', channel: 'sms', minute: 0, onlyIf: null, text: 'Hi {{firstName}}', state: 'done', outcome: 'Text sent', detail: null, at: '2026-12-23T07:00:00Z', estimated: false },
      { index: 2, id: 's2', channel: 'voice', minute: 2880, onlyIf: null, text: 'Follow-up call', state: 'current', outcome: null, detail: null, at: '2026-12-25T07:00:00Z', estimated: false },
      { index: 3, id: 's3', channel: 'sms', minute: 2885, onlyIf: { lastCallMissed: true }, text: 'Sorry we missed you', state: 'upcoming', outcome: null, detail: null, at: '2026-12-25T07:05:00Z', estimated: true },
    ],
    closeOut: { state: 'upcoming', at: '2026-12-27T07:05:00Z', hours: 48, unresponsive: true },
    events: [{ id: 'ev1', type: 'step_sent', fromStatus: null, toStatus: null, reason: null, channel: 'sms', source: 'followup', actorType: 'system', actorId: null, callId: null, payload: { step: 1 }, sequenceName: '[Test] A', createdAt: '2026-12-23T07:00:00Z' }],
  } as EnrollmentJourney;

  it('shows where the lead stands, every step with how it went or why it waits, the wait after, and what happened', () => {
    const out = text(renderToString(<JourneyView journey={journey} enrollment={enrollment} now={NOW} sequenceOff={false} />));
    expect(out).toContain('Blocked');
    expect(out).toContain('1 of 3 done');
    expect(out).toContain("Step 2 can't go out yet: see why below.");
    expect(out).toContain('added by hand');
    expect(out).toContain('Step 1 · Day 0 · Text Text sent');
    expect(out).toContain('Hi {First name}');
    expect(out).toContain('Step 2 · Day 2 · AI call Blocked');
    expect(out).toContain('Waiting for the AI assistant: attach one in Call Assistant');
    expect(out).toContain('Step 3 · Day 2 · Text Coming up');
    expect(out).toContain('Only if the call was missed');
    expect(out).toContain('If they never reply');
    expect(out).toContain('then marks them Unresponsive');
    expect(out).toContain('What happened');
    expect(out).toContain('Text sent');
  });
});
