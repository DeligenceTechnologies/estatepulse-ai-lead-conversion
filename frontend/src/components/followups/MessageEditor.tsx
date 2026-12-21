import React, { useRef } from 'react';
import { INSERT_FIELDS, fieldLabel, fromFriendly, insertAt, toFriendly } from '../../utils/messageFields';

/**
 * A follow-up text: the box and buttons that put a lead detail in. Details read as {First name}
 * in the box, as a person would write them, and are saved as the {{firstName}} the server fills in.
 */
export const MessageEditor: React.FC<{
  id: string;
  /** The message as saved, with {{keys}}. */
  value: string;
  onChange: (template: string) => void;
  invalid?: boolean;
}> = ({ id, value, onChange, invalid }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const shown = toFriendly(value);

  const insert = (key: string) => {
    const el = ref.current;
    const token = `{${fieldLabel(key)}}`;
    const { text, caret } = insertAt(shown, token, el?.selectionStart ?? shown.length, el?.selectionEnd ?? shown.length);
    onChange(fromFriendly(text));
    // After React has put the new text in, put the cursor after the field.
    requestAnimationFrame(() => {
      if (!ref.current) return;
      ref.current.focus();
      ref.current.setSelectionRange(caret, caret);
    });
  };

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold text-slate-200 mb-1.5">
        Message
      </label>
      <textarea
        ref={ref}
        id={id}
        rows={4}
        value={shown}
        onChange={(e) => onChange(fromFriendly(e.target.value))}
        aria-invalid={invalid || undefined}
        placeholder="Hi {First name}, it’s {Brokerage}. Still looking for a home? Happy to help."
        className={`w-full min-h-24 bg-slate-950 border rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y leading-relaxed ${
          invalid ? 'border-rose-500/70' : 'border-slate-800'
        }`}
      />
      <div className="flex flex-wrap gap-1.5 mt-2" role="group" aria-label="Add a lead detail">
        {INSERT_FIELDS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => insert(key)}
            title={key === 'location' ? 'Left out when the lead has no area' : undefined}
            className="inline-flex items-center h-7 px-2.5 rounded-full border border-slate-700 bg-slate-900 text-xs text-slate-300 cursor-pointer transition-colors hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            + {fieldLabel(key)}
          </button>
        ))}
      </div>
    </div>
  );
};
