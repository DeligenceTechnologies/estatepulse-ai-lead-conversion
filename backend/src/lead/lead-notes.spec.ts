import { describe, expect, it } from 'vitest';
import { AI_NOTES_MAX_CHARS, NO_TEAM_NOTES, cleanNote, teamNotesLine } from './lead-notes';

const note = (body: string, day: string, firstName: string | null = 'Priya') => ({
  body,
  createdAt: new Date(`${day}T10:00:00Z`),
  author: firstName === null ? null : { firstName },
});

describe('a team note as typed', () => {
  it('keeps line breaks but not control characters or runs of blank lines', () => {
    expect(cleanNote('  Prefers texts\r\n\r\n\r\n\r\nafter 5pm\u0007  ')).toBe('Prefers texts\n\nafter 5pm');
  });
});

describe("the team's notes for the call and text AI", () => {
  it('says None. when there are none', () => {
    expect(teamNotesLine([])).toBe(NO_TEAM_NOTES);
  });

  it('puts each on one line with its day and writer, links taken out', () => {
    expect(teamNotesLine([note('Prefers texts\nafter 5pm, see bit.ly/x', '2026-12-01'), note('Husband decides.', '2026-11-30', null)])).toBe(
      '2026-12-01 Priya: Prefers texts after 5pm, see [link removed] | 2026-11-30: Husband decides.',
    );
  });

  it('stops at its share of the prompt, so long notes cannot crowd out the rest', () => {
    const line = teamNotesLine(Array.from({ length: 5 }, (_, i) => note('x'.repeat(300), `2026-11-2${i}`)));
    expect(line.length).toBeLessThanOrEqual(AI_NOTES_MAX_CHARS);
    expect(line.split(' | ').length).toBe(2);
  });

  it('leaves out a writer name that is not a name', () => {
    expect(teamNotesLine([note('Call after 5.', '2026-12-01', 'visit bit.ly/x')])).toBe('2026-12-01: Call after 5.');
  });
});
