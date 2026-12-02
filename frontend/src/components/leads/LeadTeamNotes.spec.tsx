import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LeadNote } from '../../utils/leadNotesApi';
import { TeamNotesList } from './LeadTeamNotes';

const note = (over: Partial<LeadNote> = {}): LeadNote => ({
  id: 'n1',
  body: 'Prefers texts after 5pm',
  source: 'app',
  createdAt: '2026-12-01T10:00:00Z',
  author: { id: 'u1', name: 'Priya Shah' },
  canDelete: true,
  ...over,
});

const render = (notes: LeadNote[]) => renderToString(<TeamNotesList notes={notes} removing={null} onRemove={() => undefined} />);

describe('TeamNotesList', () => {
  it('shows each note with who wrote it', () => {
    const html = render([note()]);
    expect(html).toContain('Prefers texts after 5pm');
    expect(html).toContain('Priya Shah');
  });

  it('marks a note added through Ask EstatePulse, and names a writer who has left', () => {
    const html = render([note({ source: 'assistant', author: null })]);
    expect(html).toContain('Ask EstatePulse');
    expect(html).toContain('A former team member');
  });

  it('offers remove only on notes the viewer may remove', () => {
    expect(render([note()])).toContain('Remove note');
    expect(render([note({ canDelete: false })])).not.toContain('Remove note');
  });
});
