import {Ban, History, RotateCcw, ShieldAlert} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Button, Card, CardHeader, Modal, useToast} from '@/components/ui';
import {ApiError, apiFetch} from '@/lib/api';
import {cx, dateTime, timeAgo} from '@/lib/format';
import type {Suspension, SuspensionReason, SuspensionResult} from '@/lib/organizations';

export const SUSPENSION_REASON: Record<SuspensionReason, string> = {
  non_payment: 'Unpaid invoices',
  terms_violation: 'Terms of service violation',
  spam_abuse: 'Spam or abusive outreach',
  security: 'Security concern',
  customer_request: 'Customer asked for it',
  other: 'Other',
};

/** A starting point for the customer-facing message, per reason. Staff edit it before sending. */
const TEMPLATE: Record<SuspensionReason, string> = {
  non_payment: 'Your RealtyVA subscription has unpaid invoices. Please contact us to settle the balance and restore access.',
  terms_violation: 'Activity on your account breaks the RealtyVA Terms of Service. Please contact us to discuss next steps.',
  spam_abuse: 'We received reports of unwanted calls or texts sent from your account. Outreach is paused while we look into it.',
  security: 'We noticed activity on your account that may not be yours. Access is paused to keep your data safe.',
  customer_request: 'As you asked, your RealtyVA account has been paused. Contact us whenever you want it turned back on.',
  other: '',
};

const MESSAGE_MIN = 10;
const MESSAGE_MAX = 1000;

/** What the admin is acting on. */
export type SuspendTarget =
  | {kind: 'organization'; id: string; name: string; members: number}
  | {
      kind: 'member';
      id: string;
      name: string;
      email: string;
      orgName: string;
      onlyOwner: boolean;
    };

const path = (t: SuspendTarget, action: 'suspend' | 'reactivate') => `/admin/${t.kind === 'organization' ? 'organizations' : 'users'}/${encodeURIComponent(t.id)}/${action}`;

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

/** One toast that tells the admin what happened, emails included. */
function useOutcome() {
  const toast = useToast();
  return (done: string, r: SuspensionResult, notify: boolean) => {
    if (r.emailProblem) toast(`${done}. ${r.emailProblem}`, 'info');
    else if (notify && r.emailed) toast(`${done}. ${r.emailed === 1 ? 'Email sent' : `${r.emailed} emails sent`}.`);
    else toast(`${done}.`);
  };
}

const Textarea = ({value, onChange, placeholder, rows = 4, max, invalid}: {value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; max: number; invalid?: boolean}) => (
  <textarea
    value={value}
    rows={rows}
    maxLength={max}
    placeholder={placeholder}
    onChange={(e) => onChange(e.target.value)}
    className={cx('w-full resize-y rounded-lg border bg-surface-2 px-3 py-2 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500', invalid ? 'border-bad/60' : 'border-line')}
  />
);

export const Check = ({checked, onChange, children}: {checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode}) => (
  <label className="flex cursor-pointer items-start gap-2.5 text-[13px] text-fg-body">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 accent-brand-600" />
    <span>{children}</span>
  </label>
);

/* -------------------------------------------------------------- suspend */

export const SuspendModal = ({target, onClose, onDone}: {target: SuspendTarget | null; onClose: () => void; onDone: () => void}) => {
  const outcome = useOutcome();
  const [reason, setReason] = useState<SuspensionReason | ''>('');
  const [message, setMessage] = useState('');
  const [notify, setNotify] = useState(true);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh form each time it opens.
  useEffect(() => {
    if (!target) return;
    setReason('');
    setMessage('');
    setNotify(true);
    setConfirm('');
    setError(null);
  }, [target]);

  if (!target) return null;
  const isOrg = target.kind === 'organization';
  const trimmed = message.trim();
  const confirmWord = isOrg ? target.name : target.email;
  const ready = !!reason && trimmed.length >= MESSAGE_MIN && confirm.trim().toLowerCase() === confirmWord.trim().toLowerCase();

  const pickReason = (r: SuspensionReason) => {
    // Fill the message from the template only while the admin has not written their own.
    const prev = reason ? TEMPLATE[reason] : '';
    if (!message.trim() || message === prev) setMessage(TEMPLATE[r]);
    setReason(r);
  };

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<SuspensionResult>(path(target, 'suspend'), {
        method: 'POST',
        body: JSON.stringify({reason, message: trimmed, notify}),
      });
      outcome(`${target.name} suspended`, r, notify);
      onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title={isOrg ? 'Suspend organization' : 'Suspend member'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" icon={<Ban size={15} />} loading={busy} disabled={!ready} onClick={() => void submit()}>
            Suspend
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2.5 text-[13px] text-bad-ink">
          {isOrg ? (
            <>
              <strong>{target.name}</strong> will be signed out everywhere and no one can sign in. AI calls, texts and follow-ups stop. New leads are still saved, and nothing is deleted.
            </>
          ) : (
            <>
              <strong>{target.name}</strong> will be signed out and cannot sign in. The rest of {target.orgName} carries on.
            </>
          )}
        </div>

        {!isOrg && target.onlyOwner && (
          <div className="flex gap-2 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-[13px] text-warn-ink">
            <ShieldAlert size={15} className="mt-0.5 shrink-0" />
            <span>This is the organization's only active owner. Nobody left can manage its settings, billing or members until they are reactivated.</span>
          </div>
        )}

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-fg-muted">Reason</span>
          <select
            value={reason}
            onChange={(e) => pickReason(e.target.value as SuspensionReason)}
            className="h-9 w-full rounded-lg border border-line bg-surface-2 px-2.5 text-sm text-fg outline-none focus:border-brand-500"
          >
            <option value="" disabled>
              Pick a reason…
            </option>
            {(Object.keys(SUSPENSION_REASON) as SuspensionReason[]).map((r) => (
              <option key={r} value={r}>
                {SUSPENSION_REASON[r]}
              </option>
            ))}
          </select>
        </label>

        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="font-medium text-fg-muted">Message to the customer</span>
            <span className={cx('tnum', trimmed.length > 0 && trimmed.length < MESSAGE_MIN ? 'text-bad-ink' : 'text-fg-subtle')}>
              {message.length}/{MESSAGE_MAX}
            </span>
          </div>
          <Textarea value={message} onChange={setMessage} max={MESSAGE_MAX} invalid={trimmed.length > 0 && trimmed.length < MESSAGE_MIN} placeholder="Explain why, and what they can do about it." />
          <p className="mt-1 text-xs text-fg-subtle">Sent as written{isOrg ? ' to every member' : ''}, and kept in the account history.</p>
        </div>

        <Check checked={notify} onChange={setNotify}>
          Email {isOrg ? (target.members === 1 ? 'the 1 active member' : `all ${target.members} active members`) : target.email} about the suspension
        </Check>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-fg-muted">
            Type <span className="font-mono text-fg">{confirmWord}</span> to confirm
          </span>
          <input
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full rounded-lg border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-brand-500"
          />
        </label>

        {error && (
          <p role="alert" className="text-[13px] text-bad-ink">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
};

/* ----------------------------------------------------------- reactivate */

export const ReactivateModal = ({target, orgSuspended, onClose, onDone}: {target: SuspendTarget | null; orgSuspended?: boolean; onClose: () => void; onDone: () => void}) => {
  const outcome = useOutcome();
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setNote('');
    setNotify(true);
    setError(null);
  }, [target]);

  if (!target) return null;
  const isOrg = target.kind === 'organization';

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<SuspensionResult>(path(target, 'reactivate'), {
        method: 'POST',
        body: JSON.stringify({note: note.trim() || undefined, notify}),
      });
      outcome(`${target.name} reactivated`, r, notify);
      onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title={isOrg ? 'Reactivate organization' : 'Reactivate member'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" icon={<RotateCcw size={15} />} loading={busy} onClick={() => void submit()}>
            Reactivate
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p>
          {isOrg ? (
            <>
              Members of <strong className="text-fg">{target.name}</strong> can sign in again, and the calls, texts and follow-ups that were waiting carry on.
            </>
          ) : (
            <>
              <strong className="text-fg">{target.name}</strong> can sign in again.
            </>
          )}{' '}
          Everyone affected signs in afresh.
        </p>
        {!isOrg && orgSuspended && (
          <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2.5 text-[13px] text-warn-ink">
            The organization itself is still suspended, so they cannot sign in until it is reactivated too. No email is sent for now.
          </div>
        )}
        <div>
          <span className="mb-1.5 block text-xs font-medium text-fg-muted">Internal note (optional)</span>
          <Textarea value={note} onChange={setNote} rows={3} max={MESSAGE_MAX} placeholder="E.g. Paid in full on Dec 14. Only RealtyVA staff see this." />
        </div>
        {!(!isOrg && orgSuspended) && (
          <Check checked={notify} onChange={setNotify}>
            Email {isOrg ? 'all members' : target.email} that the account is active again
          </Check>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-bad-ink">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
};

/* -------------------------------------------------------------- display */

/** The red strip on a suspended organization or member: why, who and when. */
/** `member`: the banner is on one member's page, not the organization's. */
export const SuspendedBanner = ({s, onReactivate, member}: {s: Suspension | null; onReactivate: () => void; member?: boolean}) => (
  <div role="status" className="mb-5 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-3">
    <div className="flex min-w-0 gap-3">
      <Ban size={18} className="mt-0.5 shrink-0 text-bad-ink" />
      <div className="min-w-0 text-sm">
        <div className="font-semibold text-bad-ink">Suspended{s ? ` · ${SUSPENSION_REASON[s.reason]}` : ''}</div>
        {s ? (
          <>
            <p className="mt-1 text-[13px] whitespace-pre-line text-fg-body">{s.message}</p>
            <p className="mt-1.5 text-xs text-fg-muted">
              By {s.suspendedBy ?? 'a RealtyVA admin'} · <span title={dateTime(s.suspendedAt)}>{timeAgo(s.suspendedAt)}</span>
              {s.notified ? (member ? ' · Emailed' : ' · Members emailed') : ' · No email sent'}
            </p>
          </>
        ) : (
          <p className="mt-1 text-[13px] text-fg-body">{member ? 'They cannot sign in.' : 'Nobody in this organization can sign in, and no calls or texts go out.'}</p>
        )}
      </div>
    </div>
    <Button size="sm" icon={<RotateCcw size={14} />} onClick={onReactivate}>
      Reactivate
    </Button>
  </div>
);

/** Every suspension of this organization and its members, newest first. */
export const SuspensionHistory = ({items}: {items: Suspension[]}) => {
  if (!items.length) return null;
  return (
    <Card>
      <CardHeader title="Suspensions" sub="Visible to RealtyVA staff only" right={<History size={16} className="text-fg-subtle" />} />
      <ul className="divide-y divide-line">
        {items.map((s) => (
          <li key={s.id} className="py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-medium text-fg">{s.scope === 'organization' ? 'Organization' : (s.member?.name ?? s.member?.email ?? 'Member')}</span>
              <span className="text-fg-muted">· {SUSPENSION_REASON[s.reason]}</span>
              <span className={cx('ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium', s.liftedAt ? 'bg-surface-3 text-fg-muted' : 'bg-bad-soft text-bad-ink')}>
                {s.liftedAt ? 'Lifted' : 'In effect'}
              </span>
            </div>
            <p className="mt-1 text-[13px] whitespace-pre-line text-fg-body">{s.message}</p>
            <p className="mt-1 text-xs text-fg-subtle">
              Suspended {dateTime(s.suspendedAt)} by {s.suspendedBy ?? 'an admin'}
              {s.notified ? '' : ' (no email)'}
              {s.liftedAt && (
                <>
                  {' '}
                  · Reactivated {dateTime(s.liftedAt)} by {s.liftedBy ?? 'an admin'}
                </>
              )}
            </p>
            {s.liftNote && <p className="mt-1 text-xs text-fg-muted italic">Note: {s.liftNote}</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
};
