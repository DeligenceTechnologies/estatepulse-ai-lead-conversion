import React, { useEffect, useState } from 'react';
import { AlertTriangle, Ban, CheckCircle2, Globe2, Loader2, MessageSquare, ShieldAlert, Clock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { leadsApi, type StartPreview, type StartResult, type StartSelection } from '../../api/client';
import { getOutreachConfig, startLabel, type OutreachConfig } from '../../utils/outreachApi';
import { paceOf } from '../../utils/callPlanCopy';
import { pathForView } from '../../context/AppContext';
import { countryLabel, countryName } from '../../utils/phoneCountries';
import { OutreachPicker, initialLaunch, launchChoice, launchProblem, type Launch } from '../imports/OutreachPicker';
import { SheetError, SheetModal, errorText } from '../common/SheetModal';
import { Button } from '../common/Button';

const leads = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'lead' : 'leads'}`;
const are = (n: number) => (n === 1 ? 'is' : 'are');
/** "India", "India and Mexico", "India, Mexico and Spain". */
const listed = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The toast after starting, in plain words. */
export function startedMessage(r: StartResult, config: OutreachConfig | null): string {
  const parts: string[] = [];
  if (r.started === 0) parts.push('Nobody was started.');
  else if (r.outreach?.mode === 'scheduled') parts.push(`${leads(r.started)} scheduled. Calls start ${startLabel(r.outreach.startAt, r.outreach.timeZone)}.`);
  else if (config) parts.push(`${leads(r.started)} started. Calls begin now, up to ${paceOf(config).perBatch} at a time.`);
  else parts.push(`${leads(r.started)} started. Calls begin now.`);
  const kept = r.skipped.noPhone + r.skipped.agentTexting;
  if (kept > 0) parts.push(`${leads(kept)} ${kept === 1 ? 'stays' : 'stay'} in Saved only (no phone, or texting with an agent).`);
  if (r.heldForCountry > 0) parts.push(
      `${leads(r.heldForCountry)} ${r.heldForCountry === 1 ? 'was' : 'were'} not started and moved to Needs review: the phone number is from a country your office is not set to call. Add the country in Call Assistant → Outreach → Countries the AI Contacts to call ${r.heldForCountry === 1 ? 'it' : 'them'}.`,
    );
  if (r.skipped.gone > 0) parts.push(`${leads(r.skipped.gone)} had already been started or changed.`);
  return parts.join(' ');
}

/**
 * Start outreach for leads saved without calling (Leads → Saved only): many at once, or one
 * from its page. First it asks the server what would happen, so the person reads it before
 * confirming: how many are called, who is left out and why, and what holds some up later. Then
 * Start now or Schedule, nothing picked to begin with. Start now is refused while no number is
 * connected to call from (they would sit as "starting" for ever); a schedule is allowed.
 */
export const StartOutreachModal: React.FC<{
  selection: StartSelection;
  /** How many were picked, for the title (the preview says how many can really start). */
  count: number;
  onClose: () => void;
  onStarted: (result: StartResult, config: OutreachConfig | null) => void;
}> = ({ selection, count, onClose, onStarted }) => {
  const [preview, setPreview] = useState<StartPreview | null>(null);
  const [config, setConfig] = useState<OutreachConfig | null | undefined>(undefined);
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([leadsApi.startPreview(selection), getOutreachConfig().catch(() => null)])
      .then(([p, cfg]) => {
        if (!alive) return;
        setPreview(p);
        setConfig(cfg);
        if (cfg) setLaunch(initialLaunch(cfg));
      })
      .catch((e) => alive && setLoadError(errorText(e)));
    return () => {
      alive = false;
    };
    // The selection is fixed for the life of the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const noLine = preview !== null && !preview.phoneLine;
  // A number but no AI assistant: started anyway, but the calls wait for one (texts still go).
  const noAssistant = preview !== null && preview.phoneLine && preview.aiCalls === false;
  // Scheduling off on this server: there is only Start now.
  const mode = launch ? launch.mode : 'now';
  const problem = launch ? launchProblem(launch) : null;
  const blockedNow = noLine && mode === 'now';
  const canStart = preview !== null && preview.ready > 0 && !problem && !blockedNow && !busy;

  const start = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const choice = launch ? launchChoice(launch) : ({ mode: 'now' } as const);
      const result = await leadsApi.startOutreach(selection, choice);
      onStarted(result, config ?? null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // Named, so "a country your office does not call" is never left for the person to work out.
  const refused = preview?.countries?.refused ?? [];
  const refusedIn = refused.length ? listed(refused.map(countryLabel)) : null;
  const contactedIn = preview?.countries?.contacted.length ? listed(preview.countries.contacted.map(countryName)) : null;
  const addWhat = refused.length === 1 ? countryName(refused[0]) : refused.length > 1 ? 'those countries' : 'the country';

  const line = (icon: React.ReactNode, text: React.ReactNode) => (
    <li className="flex items-start gap-2">
      <span className="mt-0.5 shrink-0 [&>svg]:w-3.5 [&>svg]:h-3.5">{icon}</span>
      <span>{text}</span>
    </li>
  );

  return (
    <SheetModal
      title={`Start outreach for ${leads(count)}`}
      subtitle={
        // With nobody to call there is nothing to choose: the reasons below are the whole message.
        preview !== null && preview.ready === 0
          ? count === 1
            ? 'This lead is saved and has not been contacted yet.'
            : 'These leads are saved and have not been contacted yet.'
          : count === 1
            ? 'This lead is saved and has not been contacted yet. Choose when its outreach (texts and AI calls) starts.'
            : 'These leads are saved and have not been contacted yet. Choose when their outreach (texts and AI calls) starts.'
      }
      onClose={busy ? () => undefined : onClose}
    >
      {loadError ? (
        <>
          <SheetError message={loadError} />
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : preview === null || config === undefined ? (
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking these leads…
        </div>
      ) : (
        <>
          {/* Before anything is picked: who is called and who is not, and why. */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-2.5">
            <div className="text-xs font-bold text-slate-200 mb-1.5">Before you start</div>
            <ul className="text-2xs text-slate-300 space-y-1.5 list-none">
              {preview.ready > 0
                ? line(<CheckCircle2 className="text-emerald-400" />, `${leads(preview.ready)} will be contacted.`)
                : line(<Ban className="text-rose-400" />, count === 1 ? 'This lead cannot be contacted yet:' : 'None of these leads can be contacted yet:')}
              {preview.skipped.noPhone > 0 &&
                line(
                  <Ban className="text-slate-400" />,
                  count === 1
                    ? 'It has no phone number that can be called. Add one on the lead, then start it.'
                    : `${leads(preview.skipped.noPhone)} ${are(preview.skipped.noPhone)} left out: no phone number that can be called. They stay in Saved only until someone adds one.`,
                )}
              {preview.skipped.agentTexting > 0 &&
                line(
                  <MessageSquare className="text-slate-400" />,
                  count === 1
                    ? 'An agent is texting this lead. Start it once the agent hands the chat back.'
                    : `${leads(preview.skipped.agentTexting)} ${are(preview.skipped.agentTexting)} left out: an agent is texting them. They stay here until the agent hands the chat back.`,
                )}
              {preview.heldForCountry > 0 &&
                line(
                  <Globe2 className="text-amber-400" />,
                  <>
                    {count === 1
                      ? `This lead's phone number is from ${refusedIn ?? 'another country'}.`
                      : `${leads(preview.heldForCountry)} ${preview.heldForCountry === 1 ? 'has a phone number' : 'have phone numbers'} from ${refusedIn ?? 'other countries'}.`}{' '}
                    {contactedIn ? `Your office is set to call and text numbers in ${contactedIn} only` : 'Your office is not set to call that country'}, so the AI
                    will not call {count === 1 ? 'it' : preview.heldForCountry === 1 ? 'that lead' : 'those leads'}.
                    <span className="block mt-1 text-slate-400">
                      To call {count === 1 ? 'this lead' : preview.heldForCountry === 1 ? 'it' : 'them'}: add {addWhat} in{' '}
                      <Link to={{ pathname: pathForView('ai_settings'), hash: 'contact-countries' }} className="underline underline-offset-2 text-slate-200" onClick={onClose}>
                        Call Assistant → Outreach → Countries the AI Contacts
                      </Link>
                      , then start {count === 1 ? 'this lead' : preview.heldForCountry === 1 ? 'it' : 'them'} again.
                      {preview.ready > 0 &&
                        ` If you start now, ${preview.heldForCountry === 1 ? 'that lead moves' : 'those leads move'} to Leads → Needs review with this reason.`}
                    </span>
                  </>,
                )}
              {preview.skipped.gone > 0 &&
                line(<Ban className="text-slate-500" />, `${leads(preview.skipped.gone)} ${are(preview.skipped.gone)} no longer waiting (started or changed meanwhile).`)}
              {preview.warnings.consentNeeded > 0 &&
                line(
                  <ShieldAlert className="text-amber-400" />,
                  `${leads(preview.warnings.consentNeeded)} ${preview.warnings.consentNeeded === 1 ? 'has' : 'have'} no consent on record. Your office's consent rule holds them back: they move to Needs review when their first call or text comes up.`,
                )}
              {preview.warnings.timezoneUnknown > 0 &&
                line(
                  <Clock className="text-amber-400" />,
                  `${leads(preview.warnings.timezoneUnknown)} ${preview.warnings.timezoneUnknown === 1 ? 'has' : 'have'} no time zone we can trust, so ${preview.warnings.timezoneUnknown === 1 ? 'it is' : 'they are'} not called until an agent sets it on the lead.`,
                )}
            </ul>
          </div>

          {noLine && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-2xs text-amber-100">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                No phone number is connected to call from, so Start now is not possible yet. Connect one in{' '}
                <Link to={pathForView('ai_settings')} className="underline underline-offset-2" onClick={onClose}>
                  Call Assistant
                </Link>
                {/* Only when there is someone to schedule: with nobody to start, the dialog has just Close (QA L-19). */}
                {config && preview.ready > 0 ? ', or schedule the start for after it is connected.' : '.'}
              </span>
            </div>
          )}

          {noAssistant && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-2xs text-amber-100">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                No AI assistant is attached, so the AI calls wait until one is (texts still go, and no step is used up). Attach one in{' '}
                <Link to={pathForView('ai_settings')} className="underline underline-offset-2" onClick={onClose}>
                  Call Assistant
                </Link>
                .
              </span>
            </div>
          )}

          {preview.ready > 0 &&
            (config && launch ? (
              <OutreachPicker config={config} value={launch} onChange={setLaunch} />
            ) : (
              <p className="text-2xs text-slate-300">Calls start right away, a few at a time, only inside each lead's calling hours.</p>
            ))}

          {error && <SheetError message={error} />}

          {/* Nobody to call: only a way out, not a button that can never be pressed. */}
          {preview.ready === 0 ? (
            <div className="flex justify-end">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          ) : (
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
              {mode === null && <span className="text-2xs text-slate-400 sm:mr-auto">Choose Start now or Schedule first.</span>}
              {blockedNow && <span className="text-2xs text-amber-300 sm:mr-auto">Connect a phone number first, or schedule.</span>}
              <div className="flex justify-end gap-2 shrink-0">
                <Button variant="secondary" onClick={onClose} disabled={busy}>
                  Cancel
                </Button>
                <Button disabled={!canStart} loading={busy} onClick={() => void start()}>
                  {mode === 'scheduled' ? `Schedule ${leads(preview.ready)}` : mode === 'now' ? `Start ${leads(preview.ready)} now` : 'Start outreach'}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </SheetModal>
  );
};
