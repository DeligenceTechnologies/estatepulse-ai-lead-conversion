import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface RichOption {
  value: string;
  label: string;
  /** A second, quieter line: a model name, an id, a region. */
  sublabel?: string;
  /** A small pill on the right, e.g. "In use". */
  badge?: string;
  /** What the closed field shows in place of the label, when it is narrow (e.g. "IN +91"). */
  short?: string;
}

const TEXT = { md: 'text-sm', sm: 'text-xs', xs: 'text-2xs' } as const;

/**
 * A themed dropdown for picking from what a Telnyx account already has (its
 * numbers, its assistants), and for long lists such as time zones. A custom list
 * rather than a native <select>: the OS draws that popup in its own light
 * colours, ignoring the dark theme, and a long one runs the full height of the
 * screen. Here the list has a fixed height and scrolls, and long lists get a
 * filter box so even 400 time zones are one keystroke away.
 *
 * Keyboard: Enter, Space or Down opens it; Up and Down move, Enter picks, Escape closes.
 */
export const RichSelect: React.FC<{
  options: RichOption[];
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  icon?: React.ReactNode;
  mono?: boolean;
  emptyText?: string;
  /** Show the filter box from this many options up. */
  searchFrom?: number;
  searchPlaceholder?: string;
  id?: string;
  /** Id of the visible label, for screen readers. */
  labelledBy?: string;
  disabled?: boolean;
  /** Height (or vertical padding) and corners of the closed field, to match the inputs around it. */
  shape?: string;
  /** Text size of the closed field: md for roomy forms, sm and xs for dense ones. */
  size?: 'md' | 'sm' | 'xs';
  /** Classes for the outer box, e.g. a width or max-width. */
  className?: string;
}> = ({
  options,
  value,
  onChange,
  placeholder,
  icon,
  mono,
  emptyText = 'Nothing here yet.',
  searchFrom = 6,
  searchPlaceholder = 'Search…',
  id,
  labelledBy,
  disabled,
  shape = 'h-11 rounded-xl',
  size = 'md',
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  // Fixed, measured from the trigger: the dialog body scrolls, and an absolute
  // list would be clipped by it or stretch it. Opens upward when there is no room below.
  const [pos, setPos] = useState<React.CSSProperties>({});
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLUListElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const autoId = React.useId();
  const listId = `${id ?? autoId}-list`;

  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 300 && r.top > below;
    // A narrow field still gets a readable list, kept inside the window.
    const width = Math.min(Math.max(r.width, 260), window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos(
      up
        ? { position: 'fixed', left, width, bottom: window.innerHeight - r.top + 6 }
        : { position: 'fixed', left, width, top: r.bottom + 6 },
    );
  };

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const openList = () => {
    if (disabled) return;
    place();
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    // Captured and stopped, so Escape closes this list and not the dialog around it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(true);
      }
    };
    // Scrolling the page under a fixed list would leave it floating; close it instead.
    const onScroll = (e: Event) => {
      if (!listRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    // "new york" finds America/New_York: spaces and underscores match each other.
    const words = q.replace(/_/g, ' ').split(/\s+/);
    return options.filter((o) => {
      const text = `${o.label} ${o.sublabel ?? ''} ${o.value}`.toLowerCase().replace(/_/g, ' ');
      return words.every((w) => text.includes(w));
    });
  }, [options, query]);

  // On open, start at the current choice; while filtering, at the first match.
  useEffect(() => {
    if (!open) return;
    const at = query ? 0 : shown.findIndex((o) => o.value === value);
    setActive(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query]);

  // Keep the highlighted row in view. Only the list scrolls, never the page
  // (scrolling the page would close the list).
  useLayoutEffect(() => {
    const list = scrollRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 4;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 4;
    }
  }, [active, open]);

  // When it opens on the current choice, put that row in the middle of the list.
  useLayoutEffect(() => {
    if (!open || query) return;
    const list = scrollRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (list && row) list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = (v: string) => {
    onChange(v);
    close(true);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.target === triggerRef.current && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown.length) return;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i < 0 ? 0 : Math.min(shown.length - 1, Math.max(0, i + step))));
    } else if (e.key === 'Home' || e.key === 'End') {
      if (e.target instanceof HTMLInputElement) return; // moves the cursor in the search box
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : shown.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault(); // never submits the form around it
      const o = shown[active];
      if (o) pick(o.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  const selected = options.find((o) => o.value === value);
  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <div className={`relative ${className}`} ref={ref} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={labelledBy && id ? `${labelledBy} ${id}` : undefined}
        className={`w-full ${shape} bg-slate-950 border ${size === 'xs' ? 'px-2 gap-1.5' : 'px-3 gap-2.5'} flex items-center text-left transition-colors focus:outline-none focus:border-emerald-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          open ? 'border-emerald-500 ring-2 ring-emerald-500/15' : 'border-slate-800 hover:border-slate-600'
        }`}
      >
        {icon && <span className="text-emerald-400 shrink-0 [&>svg]:w-4 [&>svg]:h-4">{icon}</span>}
        <span className="min-w-0 flex-1">
          {selected ? (
            <span className="flex items-baseline gap-2 min-w-0">
              <span className={`${TEXT[size]} text-white truncate ${mono ? 'font-mono' : size === 'md' ? 'font-medium' : ''}`}>
                {selected.short ?? selected.label}
              </span>
              {selected.sublabel && !selected.short && <span className="text-2xs text-slate-500 truncate">{selected.sublabel}</span>}
            </span>
          ) : (
            <span className={`${TEXT[size]} text-slate-500 truncate block`}>{placeholder}</span>
          )}
        </span>
        <ChevronDown
          className={`${size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5'} text-slate-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div ref={listRef} style={pos} className="z-[60] bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl shadow-black/40 overflow-hidden">
          {options.length >= searchFrom && (
            <div className="p-2 border-b border-slate-800">
              <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg px-2.5 h-8">
                <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  aria-controls={listId}
                  aria-activedescendant={active >= 0 && shown[active] ? optionId(active) : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 bg-transparent text-xs text-white placeholder:text-slate-500 focus:outline-none"
                />
              </div>
            </div>
          )}
          {shown.length === 0 ? (
            <div className="px-3 py-3 text-xs text-slate-400">{options.length ? 'No matches.' : emptyText}</div>
          ) : (
            <ul ref={scrollRef} id={listId} role="listbox" aria-label={placeholder} className="relative max-h-60 overflow-y-auto overscroll-contain custom-scrollbar p-1">
              {shown.map((o, i) => {
                const isSelected = o.value === value;
                const isActive = i === active;
                return (
                  <li key={o.value} role="none">
                    <button
                      type="button"
                      role="option"
                      id={optionId(i)}
                      data-index={i}
                      tabIndex={-1}
                      aria-selected={isSelected}
                      onClick={() => pick(o.value)}
                      onMouseMove={() => i !== active && setActive(i)}
                      className={`w-full px-2.5 py-2 rounded-lg flex items-center gap-3 text-left cursor-pointer transition-colors ${
                        isSelected ? 'bg-emerald-500/10' : isActive ? 'bg-slate-800/70' : 'hover:bg-slate-800/70'
                      } ${isActive ? 'ring-1 ring-inset ring-slate-600' : ''}`}
                    >
                      <span className="min-w-0 flex-1">
                        <span className={`block text-xs truncate ${mono ? 'font-mono' : 'font-semibold'} ${isSelected ? 'text-emerald-300' : 'text-slate-100'}`}>
                          {o.label}
                        </span>
                        {o.sublabel && <span className="block text-2xs text-slate-500 truncate mt-0.5">{o.sublabel}</span>}
                      </span>
                      {o.badge && (
                        <span className="text-2xs font-semibold px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
                          {o.badge}
                        </span>
                      )}
                      {isSelected && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
