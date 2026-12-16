import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { scenarioBySlug, scenarioIcon, type DemoScenario } from './demoScenarios';

/**
 * The demo form's scenario dropdown. Built like CountryPicker (same listbox look, menu always below
 * the field), as a select-only combobox: focus stays on the field and the highlighted option is its
 * aria-activedescendant. Keyboard: arrows, Home and End move, Enter or Space picks, Escape and Tab
 * close; a letter jumps to the next scenario starting with it. The scenarios come from the server
 * (loadDemoScenarios).
 */
export const ScenarioPicker: React.FC<{
  scenarios: readonly DemoScenario[];
  value: string;
  onChange: (slug: string) => void;
  /** The id of the visible heading that names the field. */
  labelledBy: string;
  disabled?: boolean;
  /** Lets the dialog put the focus here when it opens. */
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
}> = ({ scenarios: SCENARIOS, value, onChange, labelledBy, disabled, buttonRef }) => {
  const [open, setOpen] = useState(false);
  const indexOf = (slug: string) => Math.max(0, SCENARIOS.findIndex((s) => s.slug === slug));
  const [active, setActive] = useState(() => indexOf(value));
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? ownButton;
  const listId = useId();
  const current = scenarioBySlug(SCENARIOS, value);
  const Icon = scenarioIcon(current?.icon ?? 'sparkles');

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  // The form scrolls inside the dialog: bring the whole menu into view when it opens.
  useEffect(() => {
    if (open) list.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  // Keeps the highlighted option visible as the arrows move through the menu.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const openAt = (i: number) => {
    setActive(i);
    setOpen(true);
  };

  const pick = (i: number) => {
    const s = SCENARIOS[i];
    if (s) onChange(s.slug);
    setOpen(false);
    button.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (disabled || !SCENARIOS.length) return;
    const last = SCENARIOS.length - 1;
    if (e.key === 'Escape' && open) {
      // Closes the menu, not the whole dialog.
      e.preventDefault();
      e.nativeEvent.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return openAt(indexOf(value));
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.min(last, Math.max(0, i + step)));
      return;
    }
    if ((e.key === 'Home' || e.key === 'End') && open) {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : last);
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && open) {
      e.preventDefault();
      pick(active);
      return;
    }
    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }
    if (e.key.length === 1 && /\S/.test(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const from = open ? active : indexOf(value);
      const letter = e.key.toLowerCase();
      for (let n = 1; n <= SCENARIOS.length; n++) {
        const i = (from + n) % SCENARIOS.length;
        if (SCENARIOS[i].label.toLowerCase().startsWith(letter)) {
          if (open) setActive(i);
          else onChange(SCENARIOS[i].slug);
          break;
        }
      }
    }
  };

  return (
    <div className="lp-cc lp-sp" ref={root} onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        role="combobox"
        className={`lp-cc-btn lp-sp-btn ${open ? 'is-open' : ''}`}
        aria-labelledby={labelledBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={disabled || !SCENARIOS.length}
        onClick={() => (open ? setOpen(false) : openAt(indexOf(value)))}
      >
        <span className="lp-sp-icon" aria-hidden>
          <Icon />
        </span>
        <span className={`lp-sp-value ${current ? '' : 'is-placeholder'}`}>
          {current?.label ?? (SCENARIOS.length ? 'Select a demo to experience' : 'Loading demos…')}
        </span>
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && (
        <ul ref={list} className="lp-cc-list lp-sp-list" id={listId} role="listbox" aria-labelledby={labelledBy} tabIndex={-1}>
          {SCENARIOS.map((s, i) => {
            const OptionIcon = scenarioIcon(s.icon);
            return (
              <li
                key={s.slug}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={s.slug === value}
                className={i === active ? 'is-active' : ''}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
              >
                <OptionIcon className="lp-sp-opt-icon" aria-hidden />
                <span className="lp-sp-opt-text">
                  <span className="name">{s.label}</span>
                  {s.summary && <span className="lp-sp-opt-sub">{s.summary}</span>}
                </span>
                {s.slug === value && <Check className="tick" aria-hidden />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};