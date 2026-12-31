import React, { useState } from 'react';
import { Button, type ButtonVariant } from './Button';
import { SheetError, SheetModal, errorText } from './SheetModal';

/**
 * A "Are you sure?" popup with Confirm and Cancel, for an action that is worth a second look
 * (merging two leads, undoing a merge). It replaces the "Click again to …" buttons.
 *
 * Confirm runs `onConfirm`. While it runs, both buttons wait and the popup cannot be closed.
 * If it fails, the popup stays open and shows why, so the user can try again or cancel.
 * Escape, the backdrop and the close button all cancel.
 */
export const ConfirmDialog: React.FC<{
  title: string;
  icon?: React.ReactNode;
  /** What will happen, in plain words. */
  children?: React.ReactNode;
  confirmLabel: string;
  confirmIcon?: React.ReactElement<{ className?: string }>;
  /** `danger` for an action that removes something; the default is the app's main button. */
  tone?: Extract<ButtonVariant, 'primary' | 'danger'>;
  /** Confirm waits (what it would do is still being read) or is not offered (it would be refused). */
  confirmDisabled?: boolean;
  onConfirm: () => Promise<unknown>;
  /** Cancel, Escape, the backdrop or the close button. */
  onCancel: () => void;
  /** After a confirm that succeeded; the caller closes the popup. */
  onDone: () => void;
}> = ({ title, icon, children, confirmLabel, confirmIcon, tone = 'primary', confirmDisabled = false, onConfirm, onCancel, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onDone();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <SheetModal title={title} icon={icon} onClose={() => !busy && onCancel()}>
      {children && <div className="text-xs text-slate-300 space-y-2">{children}</div>}
      {error && <SheetError message={error} />}
      <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant={tone} icon={confirmIcon} loading={busy} disabled={confirmDisabled} onClick={() => void confirm()} autoFocus>
          {confirmLabel}
        </Button>
      </div>
    </SheetModal>
  );
};
