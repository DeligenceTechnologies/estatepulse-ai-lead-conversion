import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { assistantChatApi, type MemoryItem } from '../../utils/assistantChatApi';
import { Button, IconButton } from '../common/Button';

const TEXT_LIMIT = 300;
const INPUT =
  'w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/50 focus:outline-none';

interface Limits {
  items: number;
  chars: number;
}

/**
 * The Memory tab: what the signed-in user asked the assistant to remember, to read, add, change or
 * delete. It is theirs alone; nobody else, an owner included, can open it. Reloaded after each
 * answer (`refreshKey`), since a chat can save to it.
 */
export const MemoryPanel: React.FC<{ refreshKey?: unknown }> = ({ refreshKey }) => {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    assistantChatApi
      .memory()
      .then((r) => {
        setItems(r.items);
        setLimits(r.limits);
      })
      .catch((e) => setError(messageFor(e)));
  }, []);

  useEffect(() => {
    if (refreshKey) return;
    load();
  }, [load, refreshKey]);

  // Each call answers with the saved item, or throws the server's sentence ("Memory cannot hold…").
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await work();
      load();
      return true;
    } catch (e) {
      setError(messageFor(e));
      return false;
    }
  };

  return (
    <MemoryList
      items={items}
      limits={limits}
      error={error}
      onAdd={(text) => run(() => assistantChatApi.addMemory(text))}
      onEdit={(id, text) => run(() => assistantChatApi.updateMemory(id, text))}
      onDelete={(id) => run(() => assistantChatApi.removeMemory(id))}
      onDeleteAll={() => run(() => assistantChatApi.removeAllMemory())}
    />
  );
};

export interface MemoryListProps {
  /** null while loading. */
  items: MemoryItem[] | null;
  limits: Limits | null;
  error: string | null;
  /** Each resolves true when the change was saved. */
  onAdd: (text: string) => Promise<boolean>;
  onEdit: (id: string, text: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  onDeleteAll: () => Promise<boolean>;
}

export const MemoryList: React.FC<MemoryListProps> = ({ items, limits, error, onAdd, onEdit, onDelete, onDeleteAll }) => {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    if (await onAdd(text)) setDraft('');
    setSaving(false);
  };

  return (
    <div className="space-y-3 p-3">
      <p className="text-xs leading-relaxed text-slate-400">
        What you asked the assistant to remember, in every chat. Say "remember…" in a chat, or add it here. Only you can see this.
      </p>

      <form onSubmit={(e) => void add(e)} className="flex items-center gap-1.5">
        <label className="sr-only" htmlFor="memory-add">
          Something to remember
        </label>
        <input
          id="memory-add"
          value={draft}
          maxLength={TEXT_LIMIT}
          onChange={(e) => setDraft(e.target.value)}
          placeholder='e.g. "Answer me in Hinglish"'
          className={INPUT}
        />
        <IconButton type="submit" size="sm" variant="secondary" aria-label="Add to memory" icon={<Plus />} loading={saving} disabled={!draft.trim()} />
      </form>

      {error && (
        <p role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-2xs text-rose-200">
          {error}
        </p>
      )}

      {items === null ? (
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading…
        </p>
      ) : items.length === 0 ? (
        <p className="py-4 text-center text-xs text-slate-500">Nothing saved yet.</p>
      ) : (
        <>
          <ul className="space-y-1" aria-label="Your memory">
            {items.map((item) => (
              <Item key={item.id} item={item} onEdit={onEdit} onDelete={onDelete} />
            ))}
          </ul>
          <div className="flex items-center justify-between gap-2 pt-1 text-2xs text-slate-500">
            <span>{limits ? `${items.length} of ${limits.items}` : `${items.length}`}</span>
            {confirmAll ? (
              <span className="flex items-center gap-2">
                <span>{`Delete all ${items.length}?`}</span>
                <Button size="sm" variant="danger-soft" onClick={() => void onDeleteAll().then(() => setConfirmAll(false))}>
                  Delete all
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmAll(false)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <Button variant="link" onClick={() => setConfirmAll(true)}>
                Delete all
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
};

const Item: React.FC<{ item: MemoryItem; onEdit: MemoryListProps['onEdit']; onDelete: MemoryListProps['onDelete'] }> = ({ item, onEdit, onDelete }) => {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.text);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const value = text.trim();
    if (!value || value === item.text) return setEditing(false);
    setBusy(true);
    if (await onEdit(item.id, value)) setEditing(false);
    setBusy(false);
  };

  if (editing) {
    return (
      <li className="flex items-center gap-1">
        <label className="sr-only" htmlFor={`memory-${item.id}`}>
          Edit
        </label>
        <input
          id={`memory-${item.id}`}
          autoFocus
          value={text}
          maxLength={TEXT_LIMIT}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') setEditing(false);
          }}
          className={INPUT}
        />
        <IconButton size="sm" aria-label="Save" icon={<Check />} loading={busy} onClick={() => void save()} />
        <IconButton size="sm" aria-label="Cancel" icon={<X />} onClick={() => setEditing(false)} />
      </li>
    );
  }

  return (
    <li className="group flex items-start gap-1 rounded-lg px-2 py-1.5 hover:bg-slate-800/60">
      <span className="min-w-0 flex-1 break-words text-xs text-slate-200">{item.text}</span>
      <IconButton
        size="sm"
        aria-label="Edit"
        icon={<Pencil />}
        onClick={() => {
          setText(item.text);
          setEditing(true);
        }}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      />
      <IconButton
        size="sm"
        aria-label="Delete"
        icon={<Trash2 />}
        loading={busy}
        onClick={() => {
          setBusy(true);
          void onDelete(item.id).finally(() => setBusy(false));
        }}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      />
    </li>
  );
};
