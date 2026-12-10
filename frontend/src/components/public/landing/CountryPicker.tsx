import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { COUNTRIES, type CountryId } from './demoPhone';

/**
 * The demo form's country code. A custom listbox rather than a <select>, so its menu always opens
 * below the field (a native menu is placed by the operating system) and it has one border.
 * Keyboard: arrows move, Enter or Space picks, Escape and Tab close.
 */
export const CountryPicker: React.FC<{ value: CountryId; onChange: (id: CountryId) => void }> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => Math.max(0, COUNTRIES.findIndex((c) => c.id === value)));
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const current = COUNTRIES.find((c) => c.id === value) ?? COUNTRIES[0];

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const pick = (i: number) => {
    const c = COUNTRIES[i];
    if (c) onChange(c.id);
    setOpen(false);
    button.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      // Closes the menu, not the whole form.
      e.preventDefault();
      e.nativeEvent.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (!open) {
        setActive(COUNTRIES.findIndex((c) => c.id === value));
        setOpen(true);
        return;
      }
      setActive((i) => (i + step + COUNTRIES.length) % COUNTRIES.length);
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault();
      pick(active);
      return;
    }
    if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className="lp-cc" ref={root} onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        className={`lp-cc-btn ${open ? 'is-open' : ''}`}
        aria-label={`Country: ${current.label} ${current.code}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          setActive(COUNTRIES.findIndex((c) => c.id === value));
          setOpen((o) => !o);
        }}
      >
        <span className="flag" aria-hidden>
          {current.flag}
        </span>
        {current.code}
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && (
        <ul className="lp-cc-list" id={listId} role="listbox" aria-label="Country" aria-activedescendant={`${listId}-${active}`} tabIndex={-1}>
          {COUNTRIES.map((c, i) => (
            <li
              key={c.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={c.id === value}
              className={i === active ? 'is-active' : ''}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              <span className="flag" aria-hidden>
                {c.flag}
              </span>
              <span className="name">{c.label}</span>
              <span className="code">{c.code}</span>
              {c.id === value && <Check className="tick" aria-hidden />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
