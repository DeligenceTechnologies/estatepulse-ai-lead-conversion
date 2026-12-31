import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  Clock,
  FileText,
  PhoneCall,
  PhoneOff,
  Search,
  SearchX,
  Sparkles,
  Users,
  Volume2,
} from 'lucide-react';
import { friendly } from '../../lib/api';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { listMembers, type OrganizationMember } from '../../utils/agentsApi';
import {
  getCall,
  pageCalls,
  type CallDetail,
  type CallOutcome,
  type CallPage,
} from '../../utils/historyApi';
import { CallQualificationCard } from './CallQualificationCard';
import { addDays, dayFromIsoDate, formatDateTime } from '../../lib/datetime';
import { Button } from '../common/Button';
import { EmptyState } from '../common/EmptyState';
import { ListPager } from '../common/ListPager';
import { LoadError } from '../common/LoadError';
import { Select } from '../common/Select';
import { PageLoader } from '../common/PageLoader';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { canOpenView } from '../../lib/access';

/** Calls per page of the list. */
const PAGE_SIZE = 50;

const dayStartIso = (date: string): string | undefined => {
  const day = date ? dayFromIsoDate(date) : null;
  return day === null ? undefined : new Date(day).toISOString();
};

const dayEndIso = (date: string): string | undefined => {
  const day = date ? dayFromIsoDate(date) : null;
  return day === null ? undefined : new Date(addDays(day, 1) - 1).toISOString();
};

/**
 * Call history for the office.
 *
 * Rows come from the `voice_calls` table: the recording and transcript arrive from
 * the Telnyx webhooks (call.recording.saved / .transcription.saved), and what
 * a caller may see is decided server-side by role.
 *
 * The audio element is a plain <audio controls>. A custom player would have to
 * reimplement scrubbing, buffering and keyboard access to look slightly nicer
 * than the one every browser already ships.
 */

/** Outcome badges: a soft tint, a hairline border and readable text of one hue (as the lead statuses). */
export const OUTCOME_STYLES: Record<CallOutcome, string> = {
  APPOINTMENT_BOOKED: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
  QUALIFIED: 'bg-green-500/10 text-green-300 border-green-500/25',
  HUMAN_HANDOFF: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/25',
  ANSWERED: 'bg-blue-500/10 text-blue-300 border-blue-500/25',
  IN_PROGRESS: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  NO_ANSWER: 'bg-slate-500/10 text-slate-300 border-slate-500/25',
  NOT_INTERESTED: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  FAILED: 'bg-red-500/10 text-red-300 border-red-500/25',
};

const OUTCOME_DOTS: Record<CallOutcome, string> = {
  APPOINTMENT_BOOKED: 'bg-purple-400',
  QUALIFIED: 'bg-green-400',
  HUMAN_HANDOFF: 'bg-cyan-400',
  ANSWERED: 'bg-blue-400',
  IN_PROGRESS: 'bg-amber-400',
  NO_ANSWER: 'bg-slate-400',
  NOT_INTERESTED: 'bg-rose-400',
  FAILED: 'bg-red-400',
};

export const OUTCOME_LABELS: Record<CallOutcome, string> = {
  APPOINTMENT_BOOKED: 'Appointment booked',
  QUALIFIED: 'Qualified',
  HUMAN_HANDOFF: 'Handed to agent',
  ANSWERED: 'Answered',
  IN_PROGRESS: 'In progress',
  NO_ANSWER: 'No answer',
  NOT_INTERESTED: 'Not interested',
  FAILED: 'Failed',
};

const OutcomeBadge: React.FC<{ outcome: CallOutcome }> = ({ outcome }) => (
  <span
    className={`inline-flex items-center gap-1.5 whitespace-nowrap text-2xs font-semibold pl-2 pr-2.5 py-0.5 rounded-full border shrink-0 ${OUTCOME_STYLES[outcome]}`}
  >
    <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${OUTCOME_DOTS[outcome]}`} />
    {OUTCOME_LABELS[outcome]}
  </span>
);

/** "AI: Hello" -> a bold speaker and the line. Lines without a speaker print as they are. */
const Transcript: React.FC<{ text: string }> = ({ text }) => (
  <div className="space-y-2">
    {text.split('\n').map((line, i) => {
      const m = /^([A-Za-z][\w .'-]{0,30}):\s*(.*)$/.exec(line);
      if (!m) return line.trim() ? <p key={i} className="text-xs text-slate-300 leading-relaxed">{line}</p> : null;
      const ai = /^(ai|assistant|agent ai|bot)$/i.test(m[1].trim());
      return (
        <p key={i} className="text-xs leading-relaxed">
          <span className={`font-bold mr-1.5 ${ai ? 'text-emerald-400' : 'text-sky-400'}`}>{m[1]}</span>
          <span className="text-slate-200">{m[2]}</span>
        </p>
      );
    })}
  </div>
);

/** A small figure above the list. */
const Stat: React.FC<{ label: string; value: string; hint?: string }> = ({ label, value, hint }) => (
  <div className="bg-slate-900/90 border border-slate-800 rounded-2xl px-4 py-3 shadow-lg">
    <p className="text-2xs font-semibold text-slate-400">{label}</p>
    <p className="text-xl font-bold text-white tracking-tight mt-0.5">{value}</p>
    {hint && <p className="text-2xs text-slate-500 mt-0.5">{hint}</p>}
  </div>
);

const OUTCOMES: CallOutcome[] = [
  'ANSWERED',
  'NO_ANSWER',
  'QUALIFIED',
  'APPOINTMENT_BOOKED',
  'HUMAN_HANDOFF',
  'NOT_INTERESTED',
  'IN_PROGRESS',
  'FAILED',
];

const TEMP_STYLES: Record<string, string> = {
  hot: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  warm: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  cold: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
};

export const duration = (s: number | null): string => {
  if (s == null) return '—';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}m ${r < 10 ? '0' : ''}${r}s`;
};

const selectClass =
  'bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-emerald-600';

/**
 * The recording, with a src that holds still.
 *
 * The detail view polls, and every poll can carry a newly signed link to the
 * same file. Handing each one straight to <audio> resets playback a few seconds
 * in, so the link is taken once per call and replaced only when it fails —
 * which is what an expired link does (Telnyx signs them for ten minutes).
 */
const RecordingPlayer: React.FC<{ url: string }> = ({ url }) => {
  const [src, setSrc] = useState(url);
  return (
    <audio
      controls
      preload="none"
      src={src}
      onError={() => {
        if (url !== src) setSrc(url);
      }}
      className="w-full"
    >
      Your browser cannot play this recording.
    </audio>
  );
};

export const CallsView: React.FC = () => {

  const [q, setQ] = useState('');
  // Applied separately from `q` so the list is not refetched on every keystroke.
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('');
  const [temperature, setTemperature] = useState('');
  const [agentId, setAgentId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [agents, setAgents] = useState<OrganizationMember[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  // The agent filter is for whoever sees the whole office's calls; anyone else sees only their own.
  // Listing the members needs user.view too; without it there is simply no filter.
  const { can, access } = useAuth();
  const { setActiveView } = useApp();
  const wholeOffice = can('call.view_all') || can('lead.view_all');
  useEffect(() => {
    if (!wholeOffice) return;
    void listMembers()
      .then(setAgents)
      .catch(() => setAgents([]));
  }, [wholeOffice]);

  const filterKey = `${search}|${outcome}|${temperature}|${agentId}|${from}|${to}`;
  // A page belongs to the filters it was picked under: new filters start again
  // from the first page, in the same render (no extra fetch of the old page).
  const [paging, setPaging] = useState({ filterKey, page: 1 });
  const page = paging.filterKey === filterKey ? paging.page : 1;
  const setPage = (next: number) => setPaging({ filterKey, page: next });

  // The server filters, counts and pages, so the figures cover every matching
  // call, not just the page on screen.
  const fetchCalls = useCallback(
    () =>
      friendly(
        pageCalls({
          page,
          limit: PAGE_SIZE,
          q: search || undefined,
          outcome: outcome || undefined,
          temperature: temperature || undefined,
          agentId: agentId || undefined,
          // Dates arrive as yyyy-mm-dd: days in the user's timezone, sent as
          // the UTC instants they start and end at (`to` takes its whole day).
          from: dayStartIso(from),
          to: dayEndIso(to),
        }),
      ),
    [page, search, outcome, temperature, agentId, from, to],
  );

  const callsQuery = useLiveQuery<CallPage>(fetchCalls, {
    refreshKey: `${page}|${filterKey}`,
  });
  const calls = callsQuery.data?.data ?? [];
  const meta = callsQuery.data?.meta ?? null;
  const summary = callsQuery.data?.summary ?? null;
  // Failed with nothing to show: the error stands in for the list and the figures.
  const failed = callsQuery.data === null && callsQuery.error !== null;

  // A page past the end (the matches shrank while it was open) steps back to the last one.
  useEffect(() => {
    if (meta && meta.count === 0 && meta.page > 1 && meta.total > 0) setPage(Math.max(1, meta.totalPages));
  }, [meta]);

  const fetchDetail = useCallback(
    () => (selectedId ? friendly(getCall(selectedId)) : Promise.resolve(null)),
    [selectedId],
  );
  const detailQuery = useLiveQuery<CallDetail | null>(fetchDetail, { refreshKey: selectedId });
  const detail = detailQuery.data;

  // Keep a selection alive across refetches, but never point at a call the
  // current filters have excluded.
  useEffect(() => {
    if (calls.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !calls.some((c) => c.id === selectedId)) setSelectedId(calls[0].id);
  }, [calls, selectedId]);

  const clearFilters = () => {
    setQ('');
    setOutcome('');
    setTemperature('');
    setAgentId('');
    setFrom('');
    setTo('');
  };

  const filtered = outcome || temperature || agentId || from || to || search;
  /** Loaded, and nothing came back. */
  const empty = callsQuery.data !== null && calls.length === 0;
  /** No call at all (not a filter that matched none): the page explains itself instead of showing zeros. */
  const neverCalled = empty && !filtered;

  // Figures over every call the filters match. Until they arrive (or when the
  // read failed) they show a dash: a zero would read as a real answer.
  const count = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString());
  const pct = (n: number | undefined) =>
    summary && n !== undefined && summary.total ? `${Math.round((n / summary.total) * 100)}% of calls` : undefined;

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Call History</h2>
          <p className="text-xs text-slate-400">Every AI call with its recording, transcript and outcome.</p>
        </div>
      </div>

      {callsQuery.stale && (
        <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5" />
          Showing the last good result — the most recent refresh failed.
        </div>
      )}

      {neverCalled ? (
        <EmptyState
          icon={<PhoneCall />}
          title="No calls yet"
          points={[
            { icon: <Volume2 />, title: 'Recording', text: 'Play the call back in full, when call recording is on.' },
            { icon: <FileText />, title: 'Transcript and summary', text: 'Read what was said, with a short AI summary of the call.' },
            { icon: <CalendarCheck />, title: 'Outcome', text: 'See whether the lead picked up, how interested they are and whether an appointment was booked.' },
          ]}
          action={
            canOpenView('leads', access) && (
              <Button variant="secondary" onClick={() => setActiveView('leads')} icon={<Users />}>
                Go to Leads
              </Button>
            )
          }
        >
          Calls show up here as soon as the AI places one. Each call keeps everything you need to see how it went.
        </EmptyState>
      ) : (
        <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Total calls" value={count(summary?.total)} hint={filtered && summary ? 'Matching your filters' : undefined} />
        <Stat label="Connected" value={count(summary?.connected)} hint={pct(summary?.connected)} />
        <Stat label="Avg. duration" value={duration(summary?.avgSeconds ?? null)} />
        <Stat label="Appointments booked" value={count(summary?.booked)} hint={pct(summary?.booked)} />
      </div>


      {/* Filters */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center gap-2 shadow-lg">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by lead name or number"
            className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-2 py-2 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-emerald-600"
          />
        </div>

        <Select value={outcome} onChange={(e) => setOutcome(e.target.value)} className={selectClass}>
          <option value="">All outcomes</option>
          {OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {OUTCOME_LABELS[o]}
            </option>
          ))}
        </Select>

        <Select
          value={temperature}
          onChange={(e) => setTemperature(e.target.value)}
          className={selectClass}
        >
          <option value="">All temperatures</option>
          <option value="hot">Hot</option>
          <option value="warm">Warm</option>
          <option value="cold">Cold</option>
        </Select>

        {agents.length > 0 && (
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)} className={selectClass}>
            <option value="">All agents</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {[a.firstName, a.lastName].filter(Boolean).join(' ') || a.email}
              </option>
            ))}
          </Select>
        )}

        <input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className={selectClass}
          aria-label="From date"
        />
        <input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className={selectClass}
          aria-label="To date"
        />

        {filtered && (
          <Button variant="link" onClick={clearFilters}>
            Clear
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* List */}
        <div className={`${empty ? 'lg:col-span-12' : 'lg:col-span-5'} bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-xl`}>
          <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-xs">
            <span className="font-semibold text-slate-200">
              {meta ? `${meta.total.toLocaleString()} call${meta.total === 1 ? '' : 's'}` : 'Calls'}
            </span>
          </div>

          <div className="space-y-2.5 max-h-[580px] overflow-y-auto custom-scrollbar pr-1">
            {failed ? (
              <LoadError
                title="Couldn't load your calls"
                message={callsQuery.error ?? ''}
                onRetry={callsQuery.refresh}
                retrying={callsQuery.refreshing}
              />
            ) : (
              calls.length === 0 &&
              (callsQuery.data === null ? (
                <PageLoader size="sm" label="Loading calls" />
              ) : (
                <EmptyState
                  variant="inline"
                  icon={<SearchX />}
                  title="No calls match these filters"
                  action={
                    <Button variant="secondary" size="sm" onClick={clearFilters}>
                      Clear filters
                    </Button>
                  }
                >
                  Try another name, outcome or date range, or clear the filters to see every call.
                </EmptyState>
              ))
            )}

            {calls.map((call) => (
              <div
                key={call.id}
                onClick={() => setSelectedId(call.id)}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer space-y-2.5 ${
                  call.id === selectedId
                    ? 'bg-emerald-500/[0.06] border-emerald-500/50 ring-1 ring-emerald-500/30 shadow-md'
                    : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 hover:bg-slate-950'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 border ${
                        call.outcome === 'NO_ANSWER' || call.outcome === 'FAILED'
                          ? 'bg-slate-500/10 border-slate-500/20 text-slate-400'
                          : 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400'
                      }`}
                    >
                      {call.outcome === 'NO_ANSWER' || call.outcome === 'FAILED' ? (
                        <PhoneOff className="w-4 h-4" />
                      ) : (
                        <PhoneCall className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-white truncate">{call.leadName}</div>
                      <div className="text-2xs text-slate-400 font-mono truncate">
                        {call.leadPhone ?? 'no number'}
                      </div>
                    </div>
                  </div>

                  <OutcomeBadge outcome={call.outcome} />
                </div>

                <div className="flex items-center justify-between text-2xs text-slate-400 pt-2 border-t border-slate-800">
                  <span className="flex items-center gap-2">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-500" />
                      {duration(call.durationSeconds)}
                    </span>
                    {call.recordingUrl && <Volume2 className="w-3 h-3 text-emerald-400" aria-label="Has recording" />}
                    {call.hasTranscript && <FileText className="w-3 h-3 text-cyan-400" aria-label="Has transcript" />}
                    {call.temperature && (
                      <span
                        className={`capitalize font-semibold px-2 rounded-full border ${
                          TEMP_STYLES[call.temperature] ?? 'bg-slate-500/10 text-slate-300 border-slate-500/25'
                        }`}
                      >
                        {call.temperature}
                      </span>
                    )}
                  </span>
                  <span title={formatDateTime(call.createdAt)}>
                    {formatDateTime(call.startedAt ?? call.createdAt, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {meta && (
            <ListPager
              meta={meta}
              onPageChange={setPage}
              disabled={callsQuery.data === null}
              labels={{ previous: 'Newer calls', next: 'Older calls' }}
            />
          )}
        </div>

        {/* Detail */}
        {detail ? (
          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-6 space-y-6 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold text-white">{detail.leadName}</h3>
                  <OutcomeBadge outcome={detail.outcome} />
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  <span className="font-mono text-slate-300">{detail.leadPhone}</span>
                  {' · '}
                  {detail.startedAt ? formatDateTime(detail.startedAt) : 'Not started'}
                  {' · '}
                  <span className="capitalize">{detail.direction}</span>
                  {detail.agentName && <> · Agent: {detail.agentName}</>}
                </p>
              </div>
              {/* <button
                onClick={() => setSelectedLeadId(detail.leadId)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 transition-colors cursor-pointer shrink-0"
              >
                View Lead Dossier
              </button> */}
            </div>

            {/* Recording */}
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-xl space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300 flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4 text-emerald-400" />
                  Recording
                </span>
                <span className="font-mono text-slate-400">{duration(detail.durationSeconds)}</span>
              </div>
              {detail.recordingUrl ? (
                <RecordingPlayer key={detail.id} url={detail.recordingUrl} />
              ) : (
                <p className="text-xs text-slate-500">
                  No recording yet. It arrives a minute after the call, or recording is turned off.
                </p>
              )}
            </div>

            <CallQualificationCard extractedIntel={detail.extractedIntel} />

            {/* Summary */}
            {detail.aiSummary && (
              <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-2">
                <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  AI summary
                </div>
                <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
                  {detail.aiSummary}
                </p>
              </div>
            )}

            {/* Transcript */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-cyan-400" />
                Transcript
              </div>
              <div className="max-h-72 overflow-y-auto bg-slate-950 p-4 rounded-xl border border-slate-800 custom-scrollbar">
                {detail.transcript ? (
                  <Transcript text={detail.transcript} />
                ) : (
                  <p className="text-xs text-slate-500">No transcript yet. It arrives a minute or two after the call.</p>
                )}
              </div>
            </div>
          </div>
        ) : selectedId && detailQuery.error ? (
          <div className="lg:col-span-7">
            <LoadError
              title="Couldn't load this call"
              message={detailQuery.error}
              onRetry={detailQuery.refresh}
              retrying={detailQuery.refreshing}
            />
          </div>
        ) : (
          // Nothing matched: the list takes the full width and says so; there is no call to open.
          !empty && (
            <div className="lg:col-span-7 flex items-center justify-center p-12 text-xs text-slate-500">
              {selectedId ? 'Loading call…' : ''}
            </div>
          )
        )}
      </div>
        </>
      )}
    </div>
  );
};
