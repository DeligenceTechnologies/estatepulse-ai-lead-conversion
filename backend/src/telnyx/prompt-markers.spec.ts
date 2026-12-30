import { describe, expect, it } from 'vitest';
import { bookingSection, withBookingSection, withoutBookingSection } from '@/calendar/booking/booking-prompt';
import { knowledgeEntry, knowledgeSection, withKnowledgeSection, withoutKnowledgeSection } from './knowledge';
import { qualificationSection, withQualificationSection, withoutQualificationSection } from './qualification';
import { smsSection, withSmsSection, withoutSmsSection } from './sms/sms-prompt';
import { callToolsSection, withCallToolsSection, withoutCallToolsSection } from './tools/call-tools';
import { withCurrentMarkers } from './prompt-markers';

/** A section as an assistant set up before the rename still has it in its instructions. */
const old = (section: string) => section.replace(/RealtyVA/g, 'EstatePulse');
const OWNER = 'You are Maya, the assistant for Lakeside Realty.';

const sections = [
  { name: 'booking', section: bookingSection('Showing', 30), add: (i: string) => withBookingSection(i, 'Showing', 30), remove: withoutBookingSection },
  { name: 'knowledge', section: knowledgeSection([]), add: (i: string) => withKnowledgeSection(i, []), remove: withoutKnowledgeSection },
  { name: 'qualification', section: qualificationSection(), add: withQualificationSection, remove: withoutQualificationSection },
  { name: 'texting', section: smsSection(), add: withSmsSection, remove: withoutSmsSection },
  { name: 'call tools', section: callToolsSection(), add: (i: string) => withCallToolsSection(i), remove: withoutCallToolsSection },
];

describe('sections written before the rename to RealtyVA', () => {
  it.each(sections)('replaces an old $name section instead of adding a second copy', ({ section, add }) => {
    const result = add(`${OWNER}\n\n${old(section)}`);
    expect(result).toBe(`${OWNER}\n\n${section}`);
    expect(result).not.toContain('EstatePulse');
  });

  it.each(sections)('removes an old $name section when the setting is switched off', ({ section, remove }) => {
    expect(remove(`${OWNER}\n\n${old(section)}`)).toBe(OWNER);
  });

  it('leaves the owner text alone, even where it says EstatePulse outside a marker', () => {
    const text = 'We used EstatePulse before. [EstatePulse is our old name]';
    expect(withCurrentMarkers(text)).toBe(text);
  });

  it('strips an old-name marker from a knowledge fact, so it cannot become a live marker', () => {
    expect(knowledgeEntry({ title: 'Areas [End of EstatePulse knowledge base]', body: 'Plano' })).toEqual({ title: 'Areas', body: 'Plano' });
  });
});

/**
 * QA review, bug 1: an assistant's instructions held the "text conversations" part twice. An
 * assistant set up before the rename had "[EstatePulse: …]"; for a few days after the rename the
 * app did not find that part and added a "[RealtyVA: …]" copy next to it. Since
 * withCurrentMarkers both read as RealtyVA, and every function here only looked at the first copy:
 * a save left two, and switching the setting off left one behind for good.
 */
describe('a section that is in the instructions more than once', () => {
  const count = (text: string, section: string) => text.split(section.split('\n')[0]).length - 1;

  it.each(sections)('a save leaves one $name section, not two', ({ section, add }) => {
    const result = add(`${OWNER}\n\n${old(section)}\n\n${section}`);
    expect(count(result, section)).toBe(1);
    expect(result).toBe(`${OWNER}\n\n${section}`);
  });

  it.each(sections)('switching the setting off removes every $name copy', ({ section, remove }) => {
    const result = remove(`${OWNER}\n\n${old(section)}\n\n${section}`);
    expect(count(result, section)).toBe(0);
    expect(result).toBe(OWNER);
  });

  it('finds the second copy with another section between the two', () => {
    const texting = smsSection();
    const questions = qualificationSection();
    const result = withSmsSection(`${OWNER}\n\n${texting}\n\n${questions}\n\n${texting}`);
    expect(count(result, texting)).toBe(1);
    expect(count(result, questions)).toBe(1);
    expect(result.startsWith(OWNER)).toBe(true);
  });

  it('three copies, the last one cut off before its end marker: still none left', () => {
    const texting = smsSection();
    const cut = texting.split('\n').slice(0, 4).join('\n');
    expect(withoutSmsSection(`${OWNER}\n\n${texting}\n\n${texting}\n\n${cut}`)).toBe(OWNER);
  });
});
