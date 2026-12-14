import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  Building2,
  CalendarCheck,
  Clock,
  Copy,
  GitMerge,
  Hand,
  History,
  ListChecks,
  Mail,
  MessageSquare,
  PauseCircle,
  Phone,
  PhoneCall,
  PhoneOff,
  ShieldAlert,
  Sparkles,
  UserSquare2,
} from 'lucide-react';
import {useState, type ReactNode} from 'react';
import {Link, useParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, CardHeader, Empty, KV, StatusPill, Tabs, useToast} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, date, dateTime, duration, money, num, timeAgo} from '@/lib/format';
import {leadStatusLabel, SOURCE_LABEL} from '@/lib/labels';
import type {LeadDetail as Detail} from '@/lib/leads';
import {useApiGet} from '@/lib/organizations';
import {LeadStatusBadge, LeadTemperature} from './Leads';

type Tab = 'conversation' | 'calls' | 'followups' | 'history';

/** "status_changed" → "Status changed". */
const humanize = (s: string) => {
  const t = s.replace(/[._]/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const DISPOSITION: Record<string, string> = {
  connected: 'Connected',
  no_answer: 'No answer',
  busy: 'Busy',
  rejected: 'Rejected',
  voicemail: 'Voicemail',
  short: 'Hung up quickly',
  failed: 'Failed',
  invalid_number: 'Invalid number',
};
const CALL_STATUS: Record<string, string> = {queued: 'Queued', ringing: 'Ringing', in_progress: 'In progress', completed: 'Completed', no_answer: 'No answer', failed: 'Failed'};
const ENROLL_TONE: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'neutral'> = {active: 'info', paused: 'warn', completed: 'good', stopped: 'neutral'};
const MEETING_TONE: Record<string, 'good' | 'warn' | 'bad' | 'neutral'> = {scheduled: 'good', pending: 'warn', rescheduled: 'warn', canceled: 'neutral'};
const SENDER: Record<string, string> = {ai: 'AI', lead: 'Lead', user: 'Agent'};

export const LeadDetail = () => {
  const {id = ''} = useParams();
  const {data: l, error, loading, reload} = useApiGet<Detail>(`/admin/leads/${encodeURIComponent(id)}`, 'Could not load this lead.');
  const [tab, setTab] = useState<Tab>('conversation');
  const toast = useToast();

  const back = (
    <Link to="/leads" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
      <ArrowLeft size={15} /> Leads
    </Link>
  );

  if (error?.status === 404) {
    return (
      <>
        {back}
        <Empty icon={<UserSquare2 size={20} />} title="Lead not found" body="It may have been deleted by the customer, or the link is wrong." />
      </>
    );
  }
  if (!l || l.id !== id) {
    return (
      <>
        {back}
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-sm text-bad-ink">
            <span className="flex items-center gap-2">
              <AlertTriangle size={15} /> {error.message}
            </span>
            <Button size="sm" onClick={() => void reload()}>
              Retry
            </Button>
          </div>
        ) : (
          <div aria-busy="true" className="space-y-4">
            <div className="h-16 w-80 animate-pulse rounded-xl bg-surface-2" />
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[118px] animate-pulse rounded-xl bg-surface-2" />
              ))}
            </div>
            <div className="h-80 animate-pulse rounded-xl bg-surface-2" />
          </div>
        )}
      </>
    );
  }

  const copy = (value: string, label: string) =>
    void navigator.clipboard.writeText(value).then(
      () => toast(`${label} copied`),
      () => toast('Could not copy', 'bad'),
    );
  const q = l.qualification;
  const budget =
    q.minBudget != null || q.maxBudget != null
      ? q.minBudget != null && q.maxBudget != null && q.minBudget !== q.maxBudget
        ? `${money(q.minBudget)} – ${money(q.maxBudget)}`
        : money((q.maxBudget ?? q.minBudget) as number)
      : null;
  const talkSeconds = l.calls.reduce((t, c) => t + (c.durationSeconds ?? 0), 0);

  return (
    <div className={cx('transition-opacity', loading && 'opacity-60')}>
      {back}

      <div className="mb-4 space-y-2">
        {l.mergedInto && (
          <Notice tone="info" icon={<GitMerge size={15} />}>
            Merged into{' '}
            <Link to={`/leads/${l.mergedInto.id}`} className="font-medium underline">
              {l.mergedInto.name ?? 'another lead'}
            </Link>
            {l.mergedAt && ` on ${date(l.mergedAt)}`}. The customer no longer sees this one.
          </Notice>
        )}
        {l.flags.inImportReview && (
          <Notice tone="warn" icon={<ShieldAlert size={15} />}>
            Waiting in a file-import review (or rejected there): the customer does not see it as a lead yet.
          </Notice>
        )}
        {(l.flags.optedOut || l.consent.status === 'revoked') && (
          <Notice tone="bad" icon={<PhoneOff size={15} />}>
            Opted out: no calls or texts go to this lead.
          </Notice>
        )}
        {l.flags.needsReview && (
          <Notice tone="warn" icon={<ShieldAlert size={15} />}>
            Needs review{l.flags.reviewReasons.length ? `: ${l.flags.reviewReasons.map(humanize).join(', ')}` : ''}.
          </Notice>
        )}
        {l.takenOverBy && (
          <Notice tone="info" icon={<Hand size={15} />}>
            {l.takenOverBy.name ?? 'An agent'} took over the conversation: the AI is not replying.
          </Notice>
        )}
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={l.name ?? l.email ?? '?'} size={56} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{l.name ?? 'No name'}</h1>
            <LeadStatusBadge status={l.status} />
            <LeadTemperature t={l.temperature} />
            {l.flags.paused && (
              <Badge>
                <PauseCircle size={12} /> Automation paused
              </Badge>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
            <Link to={`/organizations/${l.organization.id}`} className="flex items-center gap-1.5 hover:text-fg hover:underline">
              <Building2 size={13} /> {l.organization.name}
            </Link>
            {l.email && (
              <button onClick={() => copy(l.email!, 'Email')} className="flex items-center gap-1.5 hover:text-fg" title="Copy email">
                <Mail size={13} /> {l.email}
              </button>
            )}
            {l.phone && (
              <span className="flex items-center gap-1.5" title="Masked: only the customer sees the full number">
                <Phone size={13} /> {l.phone}
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <Clock size={13} /> Added {timeAgo(l.createdAt)}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Score" value={l.score != null ? Math.round(l.score) : '—'} hint={l.temperature ? `${humanize(l.temperature)} lead` : undefined} icon={<Sparkles size={15} />} />
        <Stat
          label="First contact"
          value={l.secondsToFirstContact != null ? duration(l.secondsToFirstContact) : 'Not yet'}
          hint={l.firstContactAt ? `after it came in · ${dateTime(l.firstContactAt)}` : 'Not contacted yet'}
          icon={<Clock size={15} />}
        />
        <Stat label="Calls" value={num(l.counts.calls)} hint={talkSeconds ? `${duration(talkSeconds)} talk time` : 'No talk time'} icon={<PhoneCall size={15} />} />
        <Stat label="Texts" value={num(l.counts.texts)} hint={l.firstResponseAt ? `Replied first ${timeAgo(l.firstResponseAt)}` : 'No reply yet'} icon={<MessageSquare size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {(l.aiSummary || l.memorySummary || l.lostReason) && (
            <Card>
              <CardHeader title="What the AI knows" right={<Bot size={16} className="text-fg-subtle" />} />
              {l.aiSummary && <p className="text-sm leading-6 text-fg-body">{l.aiSummary}</p>}
              {l.memorySummary && l.memorySummary !== l.aiSummary && <p className="mt-3 text-[13px] leading-6 text-fg-muted">{l.memorySummary}</p>}
              {l.lostReason && <p className="mt-3 text-[13px] text-fg-muted">Why it ended: {l.lostReason}</p>}
            </Card>
          )}

          <Card pad={false}>
            <div className="px-3">
              <Tabs
                value={tab}
                onChange={setTab}
                tabs={[
                  {value: 'conversation', label: 'Texts', count: l.counts.texts},
                  {value: 'calls', label: 'Calls', count: l.counts.calls},
                  {value: 'followups', label: 'Follow-ups', count: l.enrollments.length},
                  {value: 'history', label: 'History', count: l.events.length},
                ]}
              />
            </div>
            <div className="p-4">
              {tab === 'conversation' && <Conversation l={l} />}
              {tab === 'calls' && <Calls l={l} />}
              {tab === 'followups' && <Followups l={l} />}
              {tab === 'history' && <HistoryList l={l} />}
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Details" />
            <div className="divide-y divide-line">
              <KV k="Agent">
                {l.agent ? (
                  <Link to={`/users/${l.agent.id}`} className="text-brand-ink hover:underline">
                    {l.agent.name ?? l.agent.email}
                  </Link>
                ) : (
                  'Unassigned'
                )}
              </KV>
              {l.assignedAt && <KV k="Assigned">{`${timeAgo(l.assignedAt)}${l.assignmentType ? ` · ${l.assignmentType === 'ai' ? 'by AI' : 'by hand'}` : ''}`}</KV>}
              <KV k="Source">{l.source ? `${l.source.name} · ${SOURCE_LABEL[l.source.provider] ?? l.source.provider}` : 'Added manually'}</KV>
              {(l.utm.source || l.utm.campaign) && <KV k="Campaign">{[l.utm.source, l.utm.medium, l.utm.campaign].filter(Boolean).join(' / ')}</KV>}
              <KV k="Submitted">{l.submissionCount === 1 ? 'Once' : `${num(l.submissionCount)} times`}</KV>
              <KV k="Status">
                {leadStatusLabel(l.status)}
                {l.followUpReason ? ` · ${humanize(l.followUpReason)}` : ''}
              </KV>
              <KV k="Last contact">{l.lastContactAt ? timeAgo(l.lastContactAt) : 'Never'}</KV>
              {l.callbackAt && <KV k="Callback">{dateTime(l.callbackAt)}</KV>}
              {l.textBackAt && <KV k="Text back">{dateTime(l.textBackAt)}</KV>}
              <KV k="Consent">{`${humanize(l.consent.status)}${l.consent.source ? ` · ${l.consent.source}` : ''}`}</KV>
              <KV k="Email">{l.email ? l.emailValid ? 'Valid' : <span className="text-warn-ink">Looks invalid</span> : '—'}</KV>
              <KV k="Phone">{l.phone ? l.phoneValid ? 'Valid' : <span className="text-warn-ink">Looks invalid</span> : '—'}</KV>
              <KV k="Time zone">{l.timezone ?? 'From the phone number'}</KV>
              <KV k="ID">
                <button onClick={() => copy(l.id, 'ID')} className="inline-flex items-center gap-1.5 font-mono text-xs text-fg-body hover:text-fg" title="Copy">
                  {l.id.slice(0, 8)}… <Copy size={12} />
                </button>
              </KV>
            </div>
          </Card>

          <Card>
            <CardHeader title="Qualification" right={<ListChecks size={16} className="text-fg-subtle" />} />
            <div className="divide-y divide-line">
              <KV k="Looking to">{q.buyingIntent ? humanize(q.buyingIntent) : '—'}</KV>
              <KV k="Timeline">{q.timeline ?? '—'}</KV>
              <KV k="Budget">{budget ?? '—'}</KV>
              <KV k="Financing">{q.financing ?? '—'}</KV>
              <KV k="Location">{q.location ?? '—'}</KV>
              <KV k="Bedrooms">{q.bedrooms ?? '—'}</KV>
              {q.motivation && <KV k="Motivation">{q.motivation}</KV>}
            </div>
          </Card>

          {l.meetings.length > 0 && (
            <Card>
              <CardHeader title="Meetings" right={<CalendarCheck size={16} className="text-fg-subtle" />} />
              <ul className="divide-y divide-line">
                {l.meetings.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <div className="truncate text-sm text-fg">{m.title}</div>
                      <div className="text-xs text-fg-subtle">{dateTime(m.startsAt)}</div>
                    </div>
                    <StatusPill tone={MEETING_TONE[m.status] ?? 'neutral'}>{humanize(m.status)}</StatusPill>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
};

const Notice = ({tone, icon, children}: {tone: 'info' | 'warn' | 'bad'; icon: ReactNode; children: ReactNode}) => (
  <div
    role="status"
    className={cx(
      'flex items-start gap-2 rounded-xl border px-4 py-2.5 text-[13px]',
      tone === 'bad' && 'border-bad/30 bg-bad-soft text-bad-ink',
      tone === 'warn' && 'border-warn/30 bg-warn-soft text-warn-ink',
      tone === 'info' && 'border-line bg-surface-2 text-fg-body',
    )}
  >
    <span className="mt-0.5 shrink-0">{icon}</span>
    <span>{children}</span>
  </div>
);

/* ------------------------------------------------------------------ tabs */

const Conversation = ({l}: {l: Detail}) => {
  if (!l.messages.length) return <Empty icon={<MessageSquare size={18} />} title="No texts yet" />;
  return (
    <>
      {l.counts.texts > l.messages.length && (
        <p className="mb-3 text-center text-xs text-fg-subtle">
          Latest {num(l.messages.length)} of {num(l.counts.texts)} texts
        </p>
      )}
      <ol className="space-y-3">
        {l.messages.map((m) => {
          const out = m.direction === 'outbound';
          return (
            <li key={m.id} className={cx('flex', out ? 'justify-end' : 'justify-start')}>
              <div className="max-w-[80%]">
                <div
                  className={cx(
                    'rounded-2xl px-3.5 py-2 text-sm leading-5 whitespace-pre-wrap',
                    out ? 'rounded-br-md bg-brand-600 text-white' : 'rounded-bl-md bg-surface-3 text-fg',
                    m.status === 'failed' && 'opacity-60',
                  )}
                >
                  {m.body}
                </div>
                <div className={cx('mt-1 text-[11px] text-fg-subtle', out && 'text-right')}>
                  {m.senderName ?? SENDER[m.sender] ?? m.sender} · {dateTime(m.createdAt)}
                  {out && m.status !== 'delivered' && <span className={cx('ml-1', m.status === 'failed' && 'text-bad-ink')}>· {humanize(m.status)}</span>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
};

const Calls = ({l}: {l: Detail}) => {
  if (!l.calls.length) return <Empty icon={<PhoneCall size={18} />} title="No calls yet" />;
  return (
    <ul className="divide-y divide-line">
      {l.calls.map((c) => (
        <li key={c.id} className="py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-fg">{c.direction === 'inbound' ? 'Inbound call' : 'AI call'}</span>
            <StatusPill tone={c.disposition === 'connected' ? 'good' : c.status === 'failed' || c.disposition === 'failed' ? 'bad' : 'neutral'}>
              {c.disposition ? (DISPOSITION[c.disposition] ?? humanize(c.disposition)) : (CALL_STATUS[c.status] ?? humanize(c.status))}
            </StatusPill>
            {c.durationSeconds ? <span className="text-fg-muted">{duration(c.durationSeconds)}</span> : null}
            {c.handoffRequested && <Badge tone="info">Asked for an agent</Badge>}
            {c.dncDetected && <Badge tone="bad">Asked not to be called</Badge>}
            {c.recorded && <Badge>Recorded</Badge>}
            <span className="ml-auto text-xs text-fg-subtle">{dateTime(c.startedAt ?? c.createdAt)}</span>
          </div>
          {c.aiSummary && <p className="mt-1.5 text-[13px] leading-5 text-fg-body">{c.aiSummary}</p>}
        </li>
      ))}
    </ul>
  );
};

const Followups = ({l}: {l: Detail}) => {
  if (!l.enrollments.length) return <Empty icon={<ListChecks size={18} />} title="Not in any follow-up" />;
  return (
    <ul className="divide-y divide-line">
      {l.enrollments.map((e) => (
        <li key={e.id} className="py-3 first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium text-fg">{e.sequence}</span>
            <StatusPill tone={ENROLL_TONE[e.status] ?? 'neutral'}>{humanize(e.status)}</StatusPill>
            <span className="text-fg-muted">Step {e.step}</span>
            <span className="ml-auto text-xs text-fg-subtle">Started {date(e.enrolledAt)}</span>
          </div>
          <div className="mt-1 text-xs text-fg-muted">
            {e.status === 'active' && e.nextActionAt && `Next step ${timeAgo(e.nextActionAt)} · ${dateTime(e.nextActionAt)}`}
            {e.endedAt && `Ended ${dateTime(e.endedAt)}`}
            {e.stoppedReason && ` · ${humanize(e.stoppedReason)}`}
          </div>
          {e.lastError && <p className="mt-1 text-xs text-bad-ink">Last error: {e.lastError}</p>}
        </li>
      ))}
    </ul>
  );
};

const HistoryList = ({l}: {l: Detail}) => {
  if (!l.events.length) return <Empty icon={<History size={18} />} title="No history recorded" />;
  return (
    <ol className="relative ml-2 border-l border-line">
      {l.events.map((e) => (
        <li key={e.id} className="mb-4 ml-5 last:mb-0">
          <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-brand-500" />
          <div className="text-sm text-fg">
            <span className="font-medium">{humanize(e.type)}</span>
            {e.fromStatus && e.toStatus && (
              <span className="text-fg-body">
                {' '}
                · {leadStatusLabel(e.fromStatus)} → {leadStatusLabel(e.toStatus)}
              </span>
            )}
            {!e.fromStatus && e.toStatus && <span className="text-fg-body"> · {leadStatusLabel(e.toStatus)}</span>}
          </div>
          {e.reason && <div className="mt-0.5 text-[13px] text-fg-muted">{e.reason}</div>}
          <div className="mt-0.5 text-xs text-fg-subtle">
            {dateTime(e.at)} · {e.actorType === 'ai' ? 'AI' : e.actorType === 'user' ? 'An agent' : humanize(e.source)}
            {e.channel && ` · ${e.channel.toUpperCase()}`}
          </div>
        </li>
      ))}
    </ol>
  );
};
