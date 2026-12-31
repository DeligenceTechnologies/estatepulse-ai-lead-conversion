import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, UserCheck, UserX } from 'lucide-react';
import { ApiError } from '../../lib/api';
import { displayName } from '../../context/AuthContext';
import { getDeactivationImpact, type DeactivationImpact, type TeamMember } from '../../utils/usersApi';
import { ConfirmDialog } from '../common/ConfirmDialog';

const count = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * What still needs someone once a member is deactivated, one line each; empty when nothing does.
 * Unlike a delete, their leads and meetings stay in their name, so each line says what to do about it.
 */
export const deactivationLines = ({ openLeads, takenOverChats, upcomingMeetings, calendar }: DeactivationImpact): string[] => {
  const lines: string[] = [];
  if (openLeads > 0) {
    lines.push(
      `${count(openLeads, 'open lead stays', 'open leads stay')} assigned to them, with nobody working ${openLeads === 1 ? 'it' : 'them'}. Reassign ${openLeads === 1 ? 'it' : 'them'} in Leads.`,
    );
  }
  if (takenOverChats > 0) {
    lines.push(
      `${count(takenOverChats, 'text chat they took over goes', 'text chats they took over go')} back to the AI, which answers ${takenOverChats === 1 ? 'that lead' : 'those leads'} again. Automated calls and follow-ups stay off.`,
    );
  }
  if (upcomingMeetings > 0) {
    lines.push(`${count(upcomingMeetings, 'upcoming meeting is', 'upcoming meetings are')} still booked with them.`);
  }
  if (calendar) {
    lines.push(
      `They are still on your ${calendar}, which can keep booking meetings with them. Remove them from your booking page in ${calendar} to stop that. A lead booked with them is not assigned to them.`,
    );
  }
  return lines;
};

export type DeactivationCheck =
  | { state: 'loading' }
  | { state: 'known'; impact: DeactivationImpact }
  /** The server would refuse it (not an Owner, the last Owner, already inactive): say why, offer no button. */
  | { state: 'refused'; reason: string }
  /** The check itself failed. Deactivating is still theirs to choose. */
  | { state: 'unknown' };

/** The popup's words for each answer of the check. Apart from the popup so every answer can be rendered in a test. */
export const DeactivationNotice: React.FC<{ name: string; check: DeactivationCheck }> = ({ name, check }) => {
  if (check.state === 'refused') {
    return (
      <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
        <span>
          <span className="font-semibold text-rose-100">{name} can't be deactivated.</span> {check.reason}
        </span>
      </div>
    );
  }
  const lines = check.state === 'known' ? deactivationLines(check.impact) : [];
  return (
    <>
      <p>
        They are signed out and can't sign in until you reactivate them. They get no new leads and no live transfers.{' '}
        <span className="font-semibold text-slate-100">Their leads, notes and history stay in their name.</span>
      </p>

      {check.state === 'loading' && (
        <p className="flex items-center gap-1.5 text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking their leads, chats and meetings…
        </p>
      )}

      {check.state === 'unknown' && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <span>
            We couldn't check what {name} is working on. Any open leads stay assigned to them with nobody working them, so look in Leads afterwards.
          </span>
        </div>
      )}

      {check.state === 'known' &&
        (lines.length > 0 ? (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-100 space-y-2">
            <p className="flex items-center gap-1.5 font-semibold text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
              This still needs someone
            </p>
            <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="flex items-start gap-1.5 text-slate-400">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
            They have no open leads, taken-over chats or upcoming meetings, so nothing is left waiting.
          </p>
        ))}
    </>
  );
};

/**
 * "Deactivate this member?": the safe way to take someone off the team. The server counts what is
 * left waiting first (GET /user/:id/deactivation), and says whether a calendar can still book them.
 */
export const DeactivateMemberDialog: React.FC<{
  member: TeamMember;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}> = ({ member, onConfirm, onClose }) => {
  const name = displayName(member);
  const [check, setCheck] = useState<DeactivationCheck>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    getDeactivationImpact(member.id)
      .then((impact) => live && setCheck({ state: 'known', impact }))
      .catch((e: unknown) => {
        if (!live) return;
        const refused = e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
        setCheck(refused ? { state: 'refused', reason: e.message } : { state: 'unknown' });
      });
    return () => {
      live = false;
    };
  }, [member.id]);

  return (
    <ConfirmDialog
      title={`Deactivate ${name}?`}
      icon={<UserX className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />}
      tone="danger"
      confirmLabel="Deactivate"
      confirmIcon={<UserX />}
      confirmDisabled={check.state === 'loading' || check.state === 'refused'}
      onConfirm={onConfirm}
      onCancel={onClose}
      onDone={onClose}
    >
      <DeactivationNotice name={name} check={check} />
    </ConfirmDialog>
  );
};

/** What reactivating does, or why this office cannot do it (RealtyVA staff suspended the account). */
export const ReactivationNotice: React.FC<{ name: string; suspendedByStaff: boolean }> = ({ name, suspendedByStaff }) =>
  suspendedByStaff ? (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200">
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
      <span>
        <span className="font-semibold text-rose-100">{name} can't be reactivated here.</span> RealtyVA suspended this account. Contact RealtyVA support
        to have it switched back on.
      </span>
    </div>
  ) : (
    <>
      <p>They can sign in again with the same email and password, and can be given leads and live transfers again.</p>
      <p className="text-slate-400">Leads that stayed assigned to them are theirs to work again. They count toward your plan's team members.</p>
    </>
  );

export const ReactivateMemberDialog: React.FC<{
  member: TeamMember;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}> = ({ member, onConfirm, onClose }) => {
  const name = displayName(member);
  const blocked = member.suspendedByStaff === true;
  return (
    <ConfirmDialog
      title={`Reactivate ${name}?`}
      icon={<UserCheck className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />}
      confirmLabel="Reactivate"
      confirmIcon={<UserCheck />}
      confirmDisabled={blocked}
      onConfirm={onConfirm}
      onCancel={onClose}
      onDone={onClose}
    >
      <ReactivationNotice name={name} suspendedByStaff={blocked} />
    </ConfirmDialog>
  );
};
