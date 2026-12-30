import { toast } from 'react-toastify';
import { Button } from '../components/common/Button';

/** The questions on screen now, by their text. */
const asking = new Set<string>();

/**
 * A yes/no question asked as a toast, in place of window.confirm.
 *
 * Stays open until a button is pressed; resolves false if the toast goes away
 * any other way, so a caller awaiting it is never left hanging.
 */
export const confirmToast = (message: string, confirmLabel = 'OK'): Promise<boolean> => {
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
