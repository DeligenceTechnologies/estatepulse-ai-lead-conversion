import React, { useEffect, useState } from 'react';
import { Loader2, NotebookPen, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { NOTE_MAX_CHARS, addLeadNote, getLeadNotes, removeLeadNote, type LeadNote } from '../../utils/leadNotesApi';
import { Button, IconButton } from '../common/Button';

/**
 * Team notes in the lead window, in the owner app and the agent app alike: the notes, newest first,
 * and a box to add one. The call and text AI reads the newest few before it talks to the lead, so the
 * hint under the box says so. A note added through Ask EstatePulse shows a small mark.
 */
export const LeadTeamNotes: React.FC<{ leadId: string }> = ({ leadId }) => {
  const [notes, setNotes] = useState<LeadNote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setNotes(null);
    setError(null);
    getLeadNotes(leadId)
      .then((n) => !cancelled && setNotes(n))
      .catch((e) => !cancelled && setError(messageFor(e)));
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  const add = async () => {
    if (!draft.trim() || saving) return;
    setSaving(true);
    try {
      const note = await addLeadNote(leadId, draft);
      setNotes((n) => [note, ...(n ?? [])]);
      setDraft('');
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setRemoving(id);
    try {
      await removeLeadNote(leadId, id);
      setNotes((n) => (n ?? []).filter((x) => x.id !== id));
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="bg-slate-950/60 border border-slate-800 p-3 sm:p-4 rounded-xl space-y-3">
      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
        <NotebookPen className="w-4 h-4 text-emerald-400" />
        Team notes
      </h4>

      <div className="space-y-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void add();
            }
          }}
          placeholder="Add a note for your team — e.g. Prefers texts after 5pm"
          aria-label="New team note"
          maxLength={NOTE_MAX_CHARS}
          rows={2}
          className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-2xs text-slate-500">Your team sees it here, and the AI reads it before calling or texting this lead.</span>
          <Button size="sm" onClick={() => void add()} loading={saving} disabled={!draft.trim()}>
            Add note
          </Button>
        </div>
      </div>

      {error && <p className="text-xs text-rose-300">{error}</p>}
      {!notes && !error && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading notes…
        </div>
      )}
      {notes && notes.length === 0 && <p className="text-xs text-slate-500">No notes yet.</p>}
      {notes && notes.length > 0 && <TeamNotesList notes={notes} removing={removing} onRemove={(id) => void remove(id)} />}
    </div>
  );
};

/** The notes, newest first: what each says, who wrote it and when, and a remove button for whoever may. */
export const TeamNotesList: React.FC<{ notes: LeadNote[]; removing: string | null; onRemove: (id: string) => void }> = ({ notes, removing, onRemove }) => (
  <ul className="space-y-2">
    {notes.map((n) => (
      <li key={n.id} className="border border-slate-800 rounded-lg px-3 py-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-slate-100 whitespace-pre-wrap break-words">{n.body}</p>
          <p className="text-2xs text-slate-500 mt-1 flex flex-wrap items-center gap-1">
            {n.author?.name ?? 'A former team member'} · {formatDateTime(n.createdAt)}
            {n.source === 'assistant' && (
              <span className="inline-flex items-center gap-0.5" title="Added through Ask EstatePulse">
                · <Sparkles className="w-3 h-3" /> Ask EstatePulse
              </span>
            )}
          </p>
        </div>
        {n.canDelete && (
          <IconButton
            size="sm"
            className="hover:text-rose-300!"
            loading={removing === n.id}
            disabled={removing !== null}
            onClick={() => onRemove(n.id)}
            aria-label="Remove note"
            icon={<Trash2 />}
          />
        )}
      </li>
    ))}
  </ul>
);
