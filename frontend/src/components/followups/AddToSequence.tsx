import React, { useState } from 'react';
import { ListPlus } from 'lucide-react';
import { toast } from 'react-toastify';
import { LEADS_CHANGED_EVENT } from '../../api/client';
import { messageFor } from '../../lib/api';
import { addLeadsToSequence, addedMessage, TRIGGER_LABELS, type SequenceOption } from '../../utils/sequencesApi';
import { Button } from '../common/Button';
import { Select } from '../common/Select';
import { SheetError, SheetModal } from '../common/SheetModal';

interface Props {
  leadId: string;
  leadName: string;
  /** The office's live sequences. */
  options: SequenceOption[];
  /** The live sequence for the lead's situation, picked first. */
  suggestedId: string | null;
  /** Its outreach is paused: it joins paused, and the dialog says so. */
  paused?: boolean;
  /** Called once the server has added it, so the caller reloads. */
  onAdded: () => void;
}

/**
 * "Add to sequence" for one lead in Follow-up with nothing running: on its page and in Follow-ups →
 * Not in a sequence. A small dialog picks a live sequence (the one for the lead's situation first)
 * and says what happens before anything is added. The server decides the rest: it refuses a lead it
 * may not add (the reason is shown in the dialog), and a lead put back into a sequence it stopped
 * part-way goes on from that step.
 *
 * A dialog, not a popover: it opens from table rows inside clipped, scrolling cards, and from the
 * lead window, and SheetModal renders above all of them and takes Escape for itself.
 */
export const AddToSequence: React.FC<Props> = ({ leadId, leadName, options, suggestedId, paused = false, onAdded }) => {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (options.length === 0) {
    return (
      <Button variant="secondary" size="sm" disabled title="No sequence is live. Launch one in Follow-ups first." icon={<ListPlus />}>
        Add to sequence
      </Button>
    );
  }

  const openDialog = () => {
    setPicked(suggestedId ?? options[0].id);
    setError(null);
    setOpen(true);
  };
  const sequence = options.find((o) => o.id === picked) ?? null;
  const add = async (): Promise<void> => {
    if (!sequence) return;
    setSaving(true);
    setError(null);
    try {
      const result = await addLeadsToSequence(sequence.id, [leadId]);
      const { ok, text } = addedMessage(result, leadName, sequence.name);
      if (!ok) {
        setError(text);
        return;
      }
      toast.success(text);
      setOpen(false);
      window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
      onAdded();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={(e) => {
          e.stopPropagation();
          openDialog();
        }}
        icon={<ListPlus className="text-emerald-400" />}
      >
        Add to sequence
      </Button>

      {/* The dialog renders into the page body, but React still bubbles its clicks to this button's
          parents (a table row opens its lead): they stop here. */}
      {open && (
        <span className="contents" onClick={(e) => e.stopPropagation()}>
        <SheetModal title={`Add ${leadName} to a sequence`} subtitle="Pick a live sequence. Nothing is sent before its first step is due." onClose={saving ? () => undefined : () => setOpen(false)}>
          <label className="block space-y-1 text-xs">
            <span className="text-slate-400">Sequence</span>
            <Select
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.id === suggestedId ? ' (for their situation)' : o.triggers.length ? ` (${o.triggers.map((t) => TRIGGER_LABELS[t] ?? t).join(', ')})` : ''}
                </option>
              ))}
            </Select>
          </label>
          <p className="text-xs text-slate-400 leading-relaxed">
            {paused
              ? 'Their outreach is paused, so they join paused. Nothing goes until you resume it from their lead page.'
              : "Each step goes on its day, in the lead's contact hours. If they left this sequence part-way, they go on from where they stopped."}
          </p>
          {error && <SheetError message={error} />}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button onClick={() => void add()} loading={saving} disabled={!sequence}>
              Add to {sequence?.name ?? 'sequence'}
            </Button>
          </div>
        </SheetModal>
        </span>
      )}
    </>
  );
};
