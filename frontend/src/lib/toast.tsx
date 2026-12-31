import { useState } from 'react';
import { toast } from 'react-toastify';
import { Button } from '../components/common/Button';

/** A value the question is about to replace, shown whole so it can be selected, with a button that copies it. */
function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied(true))
      // No clipboard (an http page, a refused permission): the text is on screen and can be selected.
      .catch(() => undefined);
  return (
    <div className="flex items-start gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2">
      <code data-testid="confirm-copy-text" className="min-w-0 flex-1 select-all break-all font-mono text-xs text-slate-200">
        {text}
      </code>
      <Button variant="outline" size="sm" onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** The questions on screen now, by their text. */
const asking = new Set<string>();

/**
 * A yes/no question asked as a toast, in place of window.confirm.
 *
 * Stays open until a button is pressed; resolves false if the toast goes away
 * any other way, so a caller awaiting it is never left hanging.
 *
 * `copy`: a value the answer "yes" would replace (a web address), shown under the question with a
 * Copy button, so it can be kept before it is gone.
 */
export const confirmToast = (message: string, confirmLabel = 'OK', copy?: string | null): Promise<boolean> => {
  // The same question is on screen already (a second click on Delete): no second box is stacked on it,
  // and the extra click does nothing. The open box still answers the first click (QA L-14).
  if (asking.has(message)) return Promise.resolve(false);
  asking.add(message);
  return new Promise<boolean>((done) => {
    const resolve = (ok: boolean) => {
      asking.delete(message);
      done(ok);
    };
    let answered = false;
    const answer = (closeToast: () => void, ok: boolean) => {
      answered = true;
      resolve(ok);
      closeToast();
    };
    toast(
      ({ closeToast }) => (
        <div className="space-y-3">
          {/* pre-line: a longer question can put each point on its own line. */}
          <p className="whitespace-pre-line">{message}</p>
          {copy ? <CopyLine text={copy} /> : null}
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => answer(closeToast, false)}>
              Cancel
            </Button>
            <Button variant="danger" size="sm" onClick={() => answer(closeToast, true)}>
              {confirmLabel}
            </Button>
          </div>
        </div>
      ),
      {
        position: 'top-center',
        autoClose: false,
        closeOnClick: false,
        closeButton: false,
        draggable: false,
        onClose: () => {
          if (!answered) resolve(false);
        },
      },
    );
  });
};
