import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SEQUENCE_PRESETS } from '../../utils/journey';
import type { Sequence } from '../../utils/sequencesApi';
import {
  contactRulesOf,
  dayLabel,
  delayLabel,
  duplicateStep,
  effectiveOnlyIf,
  isEmptyStep,
  newStep,
  planSummary,
  presetFor,
  stepsFromPreset,
  summarizeSteps,
  toPayload,
} from '../../utils/sequenceEditor';
import { TimelineStep, conditionShort } from './TimelineStep';
import { StepSettings, type StepSettingsProps } from './StepSettings';
import { SequencePreview, voicemailLabel } from './SequencePreview';
import { OFFERED_SITUATIONS, situationOwners } from './NewSequenceDialog';
import { insertAt, readableTemplate } from './MessageEditor';

const noop = () => undefined;
// React separates adjacent text with <!-- -->, which is no space on screen.
const text = (html: string) =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
const preset = (key: string) => SEQUENCE_PRESETS.find((p) => p.key === key)!;

describe('New sequence: templates and lead categories', () => {
  it('has a template for each of the five lead categories offered, none for the retired ones', () => {
    expect(OFFERED_SITUATIONS.map((t) => t.label)).toEqual([
      'No response',
      'Warm lead',
      'Cold lead',
      'Requested a callback',
      'Cancelled meeting',
    ]);
    for (const t of OFFERED_SITUATIONS) expect(presetFor(t.value)).toBeDefined();
  });

  it('loads a template exactly as it is defined: same steps, conditions and voicemail choices', () => {
    for (const p of SEQUENCE_PRESETS) {
      const sent = toPayload(stepsFromPreset(p));
      const defined = p.steps();
      expect(sent.map((s) => [s.actionType, s.delayMinutes, s.onlyIf ?? null, s.voicemail ?? null])).toEqual(
        defined.map((s, i) => [s.actionType, s.delayMinutes, i === 0 ? null : (s.onlyIf ?? null), s.voicemail ?? null]),
      );
    }
  });

  it('knows which categories a sequence that is on already has', () => {
    const seq = (id: string, status: Sequence['status'], enrollTriggers: Sequence['enrollTriggers']) => ({ id, name: id, status, enrollTriggers }) as Sequence;
    const owners = situationOwners([seq('a', 'active', ['qualified_warm']), seq('b', 'inactive', ['qualified_cold'])]);
    expect(owners.get('qualified_warm')?.id).toBe('a');
    // An off sequence holds nothing, and the sequence being edited does not block itself.
    expect(owners.has('qualified_cold')).toBe(false);
    expect(situationOwners([seq('a', 'active', ['qualified_warm'])], 'a').size).toBe(0);
  });
});

describe('timing words', () => {
  it('counts days the same way in the summary and on the timeline (Day 1 is the day they join)', () => {
    // Cold lead: 14 + 30 + 30 = 74 days after joining, which is Day 75.
    const cold = preset('cold').steps();
    const { span, totals } = summarizeSteps(cold);
    expect(span).toBe(74 * 1440);
    expect(dayLabel(totals[totals.length - 1])).toBe('Day 75');
    expect(planSummary(cold)).toBe('1 AI call · 2 texts · last step on Day 75');
    expect(dayLabel(0)).toBe('Day 1');
    expect(dayLabel(1439)).toBe('Day 1');
    expect(dayLabel(1440)).toBe('Day 2');
    expect(planSummary([])).toBe('No steps yet');
  });

  it('writes every wait from the same point: joining for the first step, the step before for the rest', () => {
    expect(delayLabel(14 * 1440, 0)).toBe('14 days after they join');
    expect(delayLabel(0, 0)).toBe('Right when they join');
    expect(delayLabel(30 * 1440, 1)).toBe('30 days after step 1');
    expect(delayLabel(5, 2)).toBe('5 minutes after step 2');
    expect(delayLabel(0, 3)).toBe('Right after step 3');
  });
});

describe('steps built by hand', () => {
  it('a step added by hand goes out only while the lead hasn’t responded, whatever comes before it', () => {
    const call = newStep('voice');
    const [, afterCall, afterText] = toPayload([call, { ...newStep('sms'), messageTemplate: 'Hi' }, newStep('voice')]);
    expect(afterCall.onlyIf).toEqual({ lastCallMissed: true });
    expect(afterText.onlyIf).toEqual({ noReply: true });
    // The first step never has a condition.
    expect(toPayload([call])[0].onlyIf).toBeUndefined();
  });

  it('duplicates a step right after itself, with its own key; the copy’s condition fits where it lands', () => {
    const steps = stepsFromPreset(preset('no-answer'));
    const next = duplicateStep(steps, 1);
    expect(next).toHaveLength(steps.length + 1);
    expect(next[2].key).not.toBe(next[1].key);
    expect(next[2].messageTemplate).toBe(next[1].messageTemplate);
    // The copy follows a text, so "only if the call was missed" does not apply to it.
    expect(effectiveOnlyIf(next, 2)).toBeUndefined();
  });

  it('is empty until something is written, so deleting it needs no question', () => {
    expect(isEmptyStep(newStep('sms'))).toBe(true);
    expect(isEmptyStep({ messageTemplate: 'Hi', voicePrompt: '' })).toBe(false);
  });
});

describe('TimelineStep', () => {
  const steps = stepsFromPreset(preset('no-answer'));
  const { totals } = summarizeSteps(steps);
  const row = (i: number, invalid = false) =>
    text(renderToString(<TimelineStep steps={steps} index={i} at={totals[i]} selected={false} invalid={invalid} onSelect={noop} />));

  it('shows the step number, type, day, wait, condition and one line of what it says', () => {
    const html = row(1);
    expect(html).toContain('STEP 2');
    expect(html).toContain('Text message');
    expect(html).toContain('Day 2');
    expect(html).toContain('5 minutes after step 1');
    expect(html).toContain('Only if the call was missed');
    expect(html).toContain("Hi [First name], it's [Brokerage]. Just tried to call");
  });

  it('a call with no instructions says it uses the usual script', () => {
    const own = [newStep('voice')];
    expect(text(renderToString(<TimelineStep steps={own} index={0} at={1440} selected={false} invalid={false} onSelect={noop} />))).toContain(
      'Uses your AI Call Agent’s usual script',
    );
    expect(conditionShort(own, 0)).toBeNull();
  });
});

describe('StepSettings', () => {
  const steps = stepsFromPreset(preset('no-answer'));
  const render = (index: number, extra: Partial<StepSettingsProps> = {}) =>
    text(
      renderToString(
        <StepSettings
          steps={steps}
          index={index}
          at={summarizeSteps(steps).totals[index]}
          problem={null}
          voicemail={null}
          onChannel={noop}
          onWait={noop}
          onText={noop}
          onNote={noop}
          onOnlyIf={noop}
          onVoicemail={noop}
          onMove={noop}
          onDuplicate={noop}
          onRemove={noop}
          {...extra}
        />,
      ),
    );

  it('a text: its type, wait, the one condition that fits, and the message with lead details to insert', () => {
    const html = render(1);
    expect(html).toContain('Step 2 · Text message');
    expect(html).toContain('after step 1');
    expect(html).toContain('Only if they didn’t pick up the call before');
    expect(html).toContain('Insert:');
    expect(html).toContain('First name');
  });

  it('a call: instructions for the AI and what to do on voicemail; the first step has no condition', () => {
    const html = render(0);
    expect(html).toContain('AI call instructions');
    expect(html).toContain('If voicemail picks up');
    expect(html).toContain('after they join');
    expect(html).not.toContain('Only if');
  });

  it('shows what to fix', () => {
    expect(render(1, { problem: 'Write the text this step sends.' })).toContain('Write the text this step sends.');
  });
});

describe('SequencePreview', () => {
  it('reads the sequence back as a lead lives it, texts filled in for a sample lead', () => {
    const steps = stepsFromPreset(preset('canceled'));
    const html = text(
      renderToString(
        <SequencePreview
          joiners={['Cancelled meeting']}
          steps={steps}
          totals={summarizeSteps(steps).totals}
          closeOutHours={48}
          closeOutUnresponsive
          details={{ brokerage: 'Oakline Realty' } as never}
          voicemail={null}
          rules={contactRulesOf(null)}
        />,
      ),
    );
    expect(html).toContain('sorry we missed you! Would you like to pick a new time to meet with Oakline Realty?');
    expect(html).toContain('only if no reply yet');
    expect(html).toContain('The sequence stops automatically when the lead:');
    expect(html).toContain('Books an appointment');
    expect(html).toContain('Wait 2 days after the final follow-up. If the lead doesn’t respond, update their status to Unresponsive.');
    expect(html).toContain('Day 4');
  });

  it('an empty sequence says so', () => {
    const html = text(
      renderToString(
        <SequencePreview joiners={[]} steps={[]} totals={[]} closeOutHours={48} closeOutUnresponsive details={null} voicemail={null} rules={contactRulesOf(null)} />,
      ),
    );
    expect(html).toContain('No steps added yet.');
  });

  it('says what a call does on voicemail, from the step or the office setting', () => {
    const vm = { detect: true, enabled: true, message: '', defaultMessage: '', detectionPricePerCall: 0 };
    expect(voicemailLabel({ voicemail: 'skip' }, vm)).toBe('Hangs up, leaves nothing');
    expect(voicemailLabel({}, vm)).toBe('Leaves your voicemail message (your usual setting)');
    expect(voicemailLabel({ voicemail: 'leave' }, { ...vm, detect: false })).toMatch(/detection is off/);
  });
});

describe('MessageEditor', () => {
  it('puts a field where the cursor is, with a space when it would run into a word', () => {
    expect(insertAt('Hi', '{{firstName}}', 2, 2)).toEqual({ text: 'Hi {{firstName}}', caret: 16 });
    expect(insertAt('Hi , welcome', '{{firstName}}', 3, 3)).toEqual({ text: 'Hi {{firstName}}, welcome', caret: 16 });
    expect(insertAt('', '{{brokerage}}', 0, 0)).toEqual({ text: '{{brokerage}}', caret: 13 });
    expect(insertAt('Hi NAME!', '{{firstName}}', 3, 7).text).toBe('Hi {{firstName}}!');
  });

  it('reads a message with the fields named, and leaves unknown ones alone', () => {
    expect(readableTemplate('Hi {{firstName}} from {{ brokerage }} about {{location}}')).toBe('Hi [First name] from [Brokerage] about [Area]');
    expect(readableTemplate('{{unknown}}')).toBe('{{unknown}}');
  });
});
