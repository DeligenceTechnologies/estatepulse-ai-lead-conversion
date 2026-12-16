import React, { useRef } from 'react';
import { Plus } from 'lucide-react';
import { STEP_RULES } from '../../utils/sequenceSteps';

/**
 * The lead details a follow-up text can carry. The server fills each one in per
 * lead (leadVariables): a first name falls back to "there" and the brokerage is
 * the office's name, so those two are always there; the others are left out when
 * the lead's record has nothing, which is why they are offered second.
 */
export const MESSAGE_FIELDS: ReadonlyArray<{ token: string; label: string; always: boolean }> = [
  { token: '{{firstName}}', label: 'First name', always: true },
  { token: '{{brokerage}}', label: 'Brokerage', always: true },
  { token: '{{lastName}}', label: 'Last name', always: false },
  { token: '{{location}}', label: 'Area', always: false },
  { token: '{{timeline}}', label: 'Timeline', always: false },
];

const LABEL_OF = new Map(MESSAGE_FIELDS.map((f) => [f.token.slice(2, -2), f.label]));

/** A message as a person reads it: "Hi [First name], it’s [Brokerage]." rather than the raw {{tokens}}. */
export const readableTemplate = (text: string): string =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => (LABEL_OF.has(key) ? `[${LABEL_OF.get(key)}]` : whole));

const area =
  'w-full bg-slate-950 border rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y leading-relaxed';

/** The text with `token` put where the cursor was (or over the selection), and where the cursor goes next. */
export function insertAt(text: string, token: string, start: number, end: number): { text: string; caret: number } {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  // A space before the field when it would otherwise run into the word before.
  const pad = s > 0 && !/\s/.test(text[s - 1]) ? ' ' : '';
  const next = `${text.slice(0, s)}${pad}${token}${text.slice(e)}`;
  return { text: next, caret: s + pad.length + token.length };
}

/** A follow-up text: the box, buttons that put a lead detail in, and the length. */
export const MessageEditor: React.FC<{
  id: string;
  value: string;
  onChange: (text: string) => void;
  invalid?: boolean;
}> = ({ id, value, onChange, invalid }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const length = value.trim().length;
  const over = length > STEP_RULES.maxSmsChars;

  const insert = (token: string) => {
    const el = ref.current;
    const { text, caret } = insertAt(value, token, el?.selectionStart ?? value.length, el?.selectionEnd ?? value.length);
    onChange(text);
    // After React has put the new text in, put the cursor after the field.
    requestAnimationFrame(() => {
      if (!ref.current) return;
      ref.current.focus();
      ref.current.setSelectionRange(caret, caret);
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-slate-300">
          Message
        </label>
        <span className={`text-2xs tabular-nums ${over ? 'text-rose-300 font-semibold' : 'text-slate-500'}`}>
          {length.toLocaleString('en-US')} / {STEP_RULES.maxSmsChars.toLocaleString('en-US')}
        </span>
      </div>
      <textarea
        ref={ref}
        id={id}
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        placeholder="Hi {{firstName}}, it’s {{brokerage}}. Still looking for a home? Happy to help."
        className={`${area} ${invalid ? 'border-rose-500/70' : 'border-slate-800'}`}
      />
      <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Insert a lead detail">
        <span className="text-2xs text-slate-500 mr-0.5">Insert:</span>
        {MESSAGE_FIELDS.map((f) => (
          <button
            key={f.token}
            type="button"
            onClick={() => insert(f.token)}
            title={f.always ? `Adds ${f.token}` : `Adds ${f.token}. Left out when the lead has none.`}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-2xs font-semibold text-slate-300 cursor-pointer transition-colors hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <Plus className="w-3 h-3" />
            {f.label}
          </button>
        ))}
      </div>
      <p className="text-2xs text-slate-500">The opt-out line the law needs (“Reply STOP to opt out”) is added for you.</p>
    </div>
  );
};
