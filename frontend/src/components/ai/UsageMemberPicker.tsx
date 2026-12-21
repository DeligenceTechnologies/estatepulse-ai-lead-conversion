import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, UserRound, Users } from 'lucide-react';

export interface UsageMember {
  id: string;
  name: string;
}

/** Whose usage: everyone, oneself, or one member by id. */
export type Whose = 'all' | 'me' | string;

/** "Priya Shah" → "PS"; an email → its first two letters. */
const initials = (name: string): string => {
  const words = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? words[words.length - 1][0] : (words[0]?.[1] ?? ''))).toUpperCase() || '?';
};

const Avatar: React.FC<{ name: string }> = ({ name }) => (
  <span className="w-7 h-7 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-200 flex items-center justify-center shrink-0">
    {initials(name)}
  </span>
);

const IconBadge: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="w-7 h-7 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 flex items-center justify-center shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5">
    {children}
  </span>
);

interface Entry {
  value: Whose;
  label: string;
  hint: string;
  badge: React.ReactNode;
}

/**
 * AI Usage's "whose usage" picker: All members (the default), Only me, or one member, with a search
 * once the team is long. A menu rather than a native <select>, so it reads the same in every browser.
 *
 * Keyboard: Enter/Space/ArrowDown opens, arrows move, Enter picks, Escape closes.
 */
export const UsageMemberPicker: React.FC<{
  value: Whose;
  onChange: (value: Whose) => void;
  members: UsageMember[];
  /** The signed-in user, left out of Members: they are "Only me". */
  selfId: string | undefined;
  className?: string;
}> = ({ value, onChange, members, selfId, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const others = useMemo(() => members.filter((m) => m.id !== selfId), [members, selfId]);
  const searchable = others.length > 6;

  const fixed: Entry[] = [
    { value: 'all', label: 'All members', hint: 'The whole office', badge: <IconBadge><Users /></IconBadge> },
    { value: 'me', label: 'Only me', hint: 'Your own requests', badge: <IconBadge><UserRound /></IconBadge> },
  ];
  const q = query.trim().toLowerCase();
  const people: Entry[] = others
    .filter((m) => !q || m.name.toLowerCase().includes(q))
    .map((m) => ({ value: m.id, label: m.name, hint: '', badge: <Avatar name={m.name} /> }));
  const entries = [...(q ? [] : fixed), ...people];

  const current = fixed.find((e) => e.value === value) ?? (() => {
    const m = others.find((o) => o.id === value);
    return m ? { value: m.id, label: m.name, hint: '', badge: <Avatar name={m.name} /> } : fixed[0];
  })();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [open]);

  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
  }, [open, searchable]);

  const openMenu = (): void => {
    setQuery('');
    setHighlight(Math.max(0, [...fixed, ...people].findIndex((e) => e.value === value)));
    setOpen(true);
  };

  const pick = (next: Whose): void => {
    onChange(next);
    setOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!open) {
      if (['Enter', ' ', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (entries.length ? (h + 1) % entries.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (entries.length ? (h - 1 + entries.length) % entries.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = entries[highlight];
      if (entry) pick(entry.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const row = (entry: Entry, i: number) => {
    const selected = entry.value === value;
    return (
      <li
        key={entry.value}
        role="option"
        aria-selected={selected}
        onMouseEnter={() => setHighlight(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => pick(entry.value)}
        className={`mx-1.5 px-2 py-1.5 rounded-lg flex items-center gap-2.5 cursor-pointer transition-colors ${
          i === highlight ? 'bg-slate-800' : ''
        }`}
      >
        {entry.badge}
        <span className="flex-1 min-w-0">
          <span className={`block text-xs truncate ${selected ? 'font-semibold text-white' : 'text-slate-200'}`}>{entry.label}</span>
          {entry.hint && <span className="block text-2xs text-slate-500 truncate">{entry.hint}</span>}
        </span>
        {selected && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden />}
      </li>
    );
  };

  return (
    <div ref={rootRef} className={`relative ${className}`} onKeyDown={onKeyDown}>
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`Whose usage: ${current.label}`}
        className={`h-9 w-52 pl-1.5 pr-2.5 rounded-lg border flex items-center gap-2 text-xs transition-colors cursor-pointer ${
          open ? 'bg-slate-800 border-slate-600' : 'bg-slate-950/70 border-slate-800 hover:border-slate-600'
        }`}
      >
        {current.badge}
        <span className="flex-1 min-w-0 text-left font-medium text-slate-100 truncate">{current.label}</span>
        <ChevronDown className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>

      {open && (
        <div className="absolute z-30 top-full mt-1.5 right-0 sm:left-0 sm:right-auto w-72 bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl shadow-black/40 overflow-hidden">
          {searchable && (
            <div className="p-2 border-b border-slate-800">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlight(0);
                  }}
                  placeholder="Find a member…"
                  aria-label="Find a member"
                  className="w-full h-8 bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-2 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/60"
                />
              </div>
            </div>
          )}
          <ul id={listId} role="listbox" aria-label="Whose usage" className="max-h-80 overflow-y-auto custom-scrollbar py-1.5">
            {!q && fixed.map((entry, i) => row(entry, i))}
            {people.length > 0 && (
              <li role="presentation" className="px-3.5 pt-2.5 pb-1 text-2xs font-bold uppercase tracking-wider text-slate-500">
                Members · {people.length}
              </li>
            )}
            {people.map((entry, i) => row(entry, (q ? 0 : fixed.length) + i))}
            {q && people.length === 0 && <li className="px-3.5 py-6 text-center text-xs text-slate-500">No member matches “{query.trim()}”.</li>}
          </ul>
        </div>
      )}
    </div>
  );
};
