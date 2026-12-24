import React, { useEffect, useState } from 'react';
import { Archive, Loader2, PhoneCall, PhoneForwarded } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { LEADS_CHANGED_EVENT } from '../../../api/client';
import { useAuth } from '../../../context/AuthContext';
import { integrationsApi, type IntegrationConnection, type LaterLeads, type LaunchResult } from '../../../utils/integrationsApi';
import { getOutreachConfig, startLabel, type OutreachConfig } from '../../../utils/outreachApi';
import { paceOf } from '../../../utils/callPlanCopy';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { withProgressLink } from '../../outreach/progressLink';
import { OutreachPicker, PICK_FIRST, initialLaunch, launchChoice, launchProblem, type Launch } from '../../imports/OutreachPicker';
import { SendLineNote, useNoSendLine } from '../../common/SendLineNote';

const field = 'bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-2xs text-slate-100 focus:outline-none focus:border-emerald-600';
const leads = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'lead' : 'leads'}`;
const REVIEW_LINK = '/leads?tab=review';
const SAVED_LINK = '/leads?tab=saved';

/** The toast after calling an app's waiting leads, in plain words. */
function launchedMessage(r: LaunchResult, config: OutreachConfig | null): string {
  const parts: string[] = [];
  if (r.saved !== undefined) return `${leads(r.saved)} saved to Leads → Saved only. Nobody is called or texted until you start them there.`;
  if (r.outreach?.mode === 'scheduled') parts.push(`${leads(r.queued)} scheduled. Calls start ${startLabel(r.outreach.startAt, r.outreach.timeZone)}.`);
  else if (config) parts.push(`${leads(r.queued)} queued. Calls start now, up to ${paceOf(config).perBatch} at a time.`);
  else parts.push(`${leads(r.queued)} approved. Calls start now.`);
  if (r.heldForCountry > 0) parts.push(`${leads(r.heldForCountry)} stay in Needs review: the number is in a country your office does not call.`);
  return parts.join(' ');
}

/**
 * When a connected app's leads are called (backend integrations/call-plan.ts).
 *
 * - Leads that wait only for the go-ahead (what was already in the app when it
 *   was connected, or a list app's later contacts set to wait): the counts,
 *   and Start now / Schedule with what happens in the office's own numbers.
 * - A form app: new responses are called right away; said, not asked.
 * - A list app: whether contacts added later are called right away or wait.
 *
 * Leads with something to check (no phone that can be dialed, a possible
 * duplicate) always wait in Needs review; the panel says how many and where.
 */
export const CallPlanPanel: React.FC<{ connection: IntegrationConnection; syncing: boolean; onChanged: () => void }> = ({ connection: c, syncing, onChanged }) => {
  const calling = c.calling!;
  const { can } = useAuth();
  const canApprove = can('import.approve');
  const navigate = useNavigate();
  const app = c.providerName;
  const { ready, check } = calling.waiting;
  const [config, setConfig] = useState<OutreachConfig | null | undefined>(undefined);
  const [launch, setLaunch] = useState<Launch | null>(null);
  // In the decision box the answer follows what is picked for the waiting leads (saved: save; called: call) until
  // someone changes it; elsewhere the picker shows what happens now (never chosen = they wait).
  const [later, setLater] = useState<LaterLeads>(calling.later ?? 'call');
  const [laterTouched, setLaterTouched] = useState(false);
  const [saved, setSaved] = useState<LaterLeads>(calling.later ?? 'review');
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState<null | 'launch' | 'later'>(null);
  // Nothing can be sent yet (no phone line, a refused key, the office on hold): "call now" is not
  // offered, a schedule or Save only still is. Same rule as approving and uploading.
  const noLine = useNoSendLine(ready > 0 && canApprove);

  useEffect(() => {
    setLater(calling.later ?? 'call');
    setSaved(calling.later ?? 'review');
  }, [calling.later]);

  // Read once there is something to call: the limits the "What happens" box spells out.
  const deciding = ready > 0 && canApprove;
  useEffect(() => {
    if (!deciding || config !== undefined) return;
    getOutreachConfig()
      .then((cfg) => {
        setConfig(cfg);
        if (cfg) setLaunch(initialLaunch(cfg));
      })
      .catch(() => setConfig(null));
  }, [deciding, config]);

  // Picking what happens to the waiting leads suggests the same for later ones, until the owner sets it.
  const pick = (l: Launch) => {
    setLaunch(l);
    if (!laterTouched && calling.later === null && l.mode) setLater(l.mode === 'save' ? 'save' : 'call');
  };

  const saveLater = async (value: LaterLeads) => {
    const before = saved;
    setSaved(value);
    setBusy('later');
    try {
      await integrationsApi.updateCalling(c.id, { later: value });
      toast.success(
        value === 'call'
          ? `New ${app} contacts will be called as they arrive.`
          : value === 'save'
            ? `New ${app} contacts will be saved only, with no outreach.`
            : `New ${app} contacts will wait for your approval.`,
      );
      onChanged();
    } catch (e) {
      setSaved(before);
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  const callThem = async () => {
    setBusy('launch');
    try {
      const choice = launch ? launchChoice(launch) : ({ mode: 'now' } as const);
      const { launched } = await integrationsApi.updateCalling(c.id, { launch: choice, ...(calling.kind === 'list' ? { later } : {}) });
      if (launched)
        toast.success(withProgressLink(launchedMessage(launched, config ?? null), launched.outreach && launched.queued > 0 && can('import.view') ? () => navigate('/outreach') : null));
      window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
      onChanged();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  /** In the decision box the choice is saved with the launch; on its own it saves at once. */
  const laterPicker = (inBox: boolean) => (
    <label className="flex flex-wrap items-center gap-2 text-2xs text-slate-300">
      <span className="font-semibold">New contacts added to {app} later</span>
      <Select
        className={field}
        value={inBox ? later : saved}
        disabled={!canApprove || busy !== null}
        onChange={(e) => {
          const value = e.target.value as LaterLeads;
          if (inBox) {
            setLater(value);
            setLaterTouched(true);
          } else void saveLater(value);
        }}
        aria-label={`What happens to new contacts added to ${app} later`}
      >
        <option value="call">Are called right away</option>
        <option value="review">Wait for my approval</option>
        <option value="save">Are saved only (no outreach)</option>
      </Select>
      {busy === 'later' && <Loader2 className="w-3 h-3 animate-spin" />}
    </label>
  );

  const checkLine = check > 0 && (
    <p className="text-2xs text-slate-400">
      {leads(check)} from {app} {check === 1 ? 'needs' : 'need'} a check first (no phone, a phone without its country code, a possible duplicate, or a
      do-not-contact match). {check === 1 ? 'It is' : 'They are'} not called until someone checks {check === 1 ? 'it' : 'them'} in{' '}
      <Link to={REVIEW_LINK} className="underline underline-offset-2 hover:text-slate-200">
        All Leads → Needs review
      </Link>
      .
    </p>
  );

  // More records than one sync reads: the first import never finishes, so nothing is called on arrival. Said plainly.
  const cappedLine = calling.capped ? (
    <p className="text-2xs text-amber-200/90">
      {app} has more than {calling.capped.toLocaleString('en-US')} records, and RealtyVA reads up to {calling.capped.toLocaleString('en-US')} per sync. So new{' '}
      {calling.kind === 'form' ? 'responses' : 'contacts'} are not called right away: they wait in All Leads → Needs review for your approval.
    </p>
  ) : null;

  // Reading what was already in the app: nothing to decide yet, and nobody is called meanwhile.
  if (!calling.firstImportDone && ready === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-2xs text-slate-300 flex items-start gap-2">
        {syncing ? <Loader2 className="w-3.5 h-3.5 mt-0.5 shrink-0 animate-spin text-sky-300" /> : <PhoneCall className="w-3.5 h-3.5 mt-0.5 shrink-0 text-slate-500" />}
        <span className="space-y-1">
          <span className="block">
            {syncing ? `Reading what is already in ${app}. ` : `The leads already in ${app} are read on the next sync. `}
            Nobody is called until you choose when, here, once they are in.
          </span>
          {cappedLine}
        </span>
      </div>
    );
  }

  if (ready > 0) {
    const mode = launch ? launch.mode : 'now';
    return (
      <div className="rounded-xl border border-brand-500/30 bg-brand-500/5 p-3 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold text-white flex items-center gap-1.5">
              <PhoneForwarded className="w-3.5 h-3.5 text-brand-300" />
              {leads(ready)} from {app} {ready === 1 ? 'is' : 'are'} ready to call
            </div>
            <p className="text-2xs text-slate-400 mt-0.5">
              {calling.kind === 'form'
                ? `These responses were already in ${app} before you connected it, so they wait for your go-ahead. `
                : `They came in from ${app} and wait for your go-ahead. `}
              Nobody is called until you choose when.
            </p>
            {cappedLine && <div className="mt-1">{cappedLine}</div>}
          </div>
          {!open && canApprove && (
            <Button size="sm" onClick={() => setOpen(true)}>
              Choose what happens
            </Button>
          )}
        </div>

        {!canApprove && <p className="text-2xs text-slate-400">Someone who can approve leads chooses when they are called.</p>}

        {open && canApprove && (
          <>
            {config === undefined && (
              <div className="flex items-center gap-2 text-2xs text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading your call settings…
              </div>
            )}
            {config && launch && <OutreachPicker config={config} value={launch} onChange={pick} title="What happens to them" allowSave />}
            {noLine && <SendLineNote block={noLine} after="You can still schedule them or save them for later." />}
            {config === null && <p className="text-2xs text-slate-300">They are called right away, a few at a time, only inside each lead's calling hours.</p>}
            {calling.kind === 'list' && laterPicker(true)}
            {calling.kind === 'form' && !calling.capped && <p className="text-2xs text-slate-400">New responses to the form are called right away, with no approval.</p>}
            {checkLine}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {mode === null && <span className="text-2xs text-slate-400 mr-auto">{PICK_FIRST}</span>}
              {mode === 'now' && noLine && <span className="text-2xs text-amber-300/90 mr-auto">No phone line can call yet: schedule them or save them for later.</span>}
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setOpen(false)} title="They stay in All Leads → Needs review until you choose">
                Not now
              </Button>
              <Button
                size="sm"
                icon={mode === 'save' ? <Archive /> : <PhoneCall />}
                loading={busy === 'launch'}
                disabled={busy !== null || config === undefined || (launch !== null && launchProblem(launch) !== null) || (mode === 'now' && noLine !== null)}
                onClick={() => void callThem()}
              >
                {mode === 'scheduled'
                  ? `Schedule ${leads(ready)}`
                  : mode === 'save'
                    ? `Save ${leads(ready)} only`
                    : mode === 'now'
                      ? `Call ${leads(ready)} now`
                      : 'Choose above'}
              </Button>
            </div>
          </>
        )}
        {!open && (
          <p className="text-2xs text-slate-500">
            They wait in{' '}
            <Link to={REVIEW_LINK} className="underline underline-offset-2 hover:text-slate-300">
              All Leads → Needs review
            </Link>{' '}
            until you choose.
          </p>
        )}
      </div>
    );
  }

  // Nothing waiting for the go-ahead: what happens to the next lead from this app.
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 space-y-1.5">
      {calling.kind === 'form' ? (
        <p className="text-2xs text-slate-300 flex items-start gap-2">
          <PhoneCall className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-400" />
          <span>
            New responses are called right away, with no approval, inside each lead's calling hours. A response without a phone that can be dialed waits in
            Needs review.
          </span>
        </p>
      ) : (
        <>
          {laterPicker(false)}
          <p className="text-2xs text-slate-500">
            {saved === 'call' ? (
              `Each new contact is called right away, inside their calling hours. One without a phone that can be dialed waits in Needs review.`
            ) : saved === 'save' ? (
              <>
                Each new contact is saved to{' '}
                <Link to={SAVED_LINK} className="underline underline-offset-2 hover:text-slate-300">
                  Leads → Saved only
                </Link>
                . Nobody is called or texted until you start them there.
              </>
            ) : (
              `Each new contact waits here for you to choose when to call it.`
            )}
          </p>
        </>
      )}
      {checkLine}
    </div>
  );
};
