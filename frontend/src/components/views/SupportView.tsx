import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bug,
  CheckCircle2,
  Clock,
  CreditCard,
  HelpCircle,
  Inbox,
  LifeBuoy,
  Mail,
  MessageSquare,
  MessageSquarePlus,
  Plug,
  Send,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { Button } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { messageFor } from '../../lib/api';
import {
  IMPACTS,
  STATUS_INFO,
  supportApi,
  supportChanged,
  TOPIC_LABEL,
  TOPICS,
  type SupportImpact,
  type SupportList,
  type SupportStatus,
  type SupportThread,
  type SupportTicketRow,
  type SupportTopic,
} from '../../utils/supportApi';

/** The app page they were on before opening Help, so support sees where the problem is. */
const lastAppPage = () => {
  try {
    return sessionStorage.getItem('realtyva:last-page') ?? undefined;
  } catch {
    return undefined;
  }
};

const card = 'bg-slate-900/90 border border-slate-800 rounded-2xl shadow-lg';
const field =
  'w-full rounded-xl border border-slate-700 bg-slate-950/60 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-400 outline-none transition-colors focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20';

const TOPIC_ICON: Record<SupportTopic, LucideIcon> = {
  bug: Bug,
  integrations: Plug,
  messaging: MessageSquare,
  assistant: Sparkles,
  billing: CreditCard,
  account: Users,
  other: HelpCircle,
};

/** How soon the team answers first, by impact (the support SLA: high 4h, normal 24h, low 3 days). */
const REPLY_WITHIN: Record<SupportImpact, string> = {
  blocking: 'within 4 hours',
  problem: 'within 1 business day',
  question: 'within 3 days',
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const StatusPill: React.FC<{ status: SupportStatus }> = ({ status }) => (
  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${STATUS_INFO[status].tone}`}>{STATUS_INFO[status].label}</span>
);

type Filter = 'all' | 'pending' | 'open' | 'resolved' | 'closed';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'Active' },
  { value: 'pending', label: 'Needs your reply' },
  { value: 'open', label: 'With RealtyVA' },
  { value: 'resolved', label: 'Solved' },
  { value: 'closed', label: 'Closed' },
];

/**
 * Help & support: write to the RealtyVA team and follow the conversation. Replies arrive here and by
 * email. The URL holds what is open (?ticket=<id>, ?new=1[&topic=]) so the link in the email lands on it.
 */
export const SupportView: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const ticketId = params.get('ticket');
  const composing = params.get('new') === '1';
  const presetTopic = (TOPICS.find((t) => t.value === params.get('topic'))?.value ?? '') as SupportTopic | '';
  const [filter, setFilter] = useState<Filter>('all');
  const [active, setActive] = useState<SupportList | null>(null);
  const [closed, setClosed] = useState<SupportList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setActive(await supportApi.list('active'));
      setError(null);
    } catch (e) {
      setError(messageFor(e));
    }
  }, []);
  const loadClosed = useCallback(async () => {
    try {
      setClosed(await supportApi.list('closed'));
    } catch (e) {
      setError(messageFor(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (filter === 'closed') void loadClosed();
  }, [filter, loadClosed]);

  const open = (patch: { ticket?: string | null; new?: boolean; topic?: SupportTopic }) =>
    setParams((cur) => {
      const next = new URLSearchParams(cur);
      for (const k of ['ticket', 'new', 'topic']) next.delete(k);
      if (patch.ticket) next.set('ticket', patch.ticket);
      if (patch.new) next.set('new', '1');
      if (patch.topic) next.set('topic', patch.topic);
      return next;
    });

  const counts = useMemo(() => {
    const t = active?.tickets ?? [];
    return {
      all: t.length,
      pending: t.filter((x) => x.status === 'pending').length,
      open: t.filter((x) => x.status === 'open').length,
      resolved: t.filter((x) => x.status === 'resolved').length,
    };
  }, [active]);

  const rows = filter === 'closed' ? closed?.tickets : filter === 'all' ? active?.tickets : active?.tickets.filter((t) => t.status === filter);
  const loading = filter === 'closed' ? !closed && !error : !active && !error;
  const detailOpen = composing || !!ticketId;
  // First visit: no requests at all, so the guide gets the whole width instead of an empty list.
  const firstVisit = !!active && active.tickets.length === 0 && filter === 'all' && !detailOpen;

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto text-slate-100 space-y-6">
      {/* Header: the same shape as Plans & Pricing. */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Help &amp; Support</h2>
          <p className="text-xs text-slate-400">
            Ask the RealtyVA team anything. We reply here and by email.
            {active?.seesWholeOffice ? ' You see every request from your office.' : ''}
          </p>
        </div>
        <Button size="sm" icon={<MessageSquarePlus />} onClick={() => open({ new: true })} disabled={composing}>
          New request
        </Button>
      </div>

      {active && active.unread > 0 && !detailOpen && (
        <div className="flex items-center gap-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-200">
          <Mail className="h-4 w-4 shrink-0" />
          RealtyVA replied to {active.unread === 1 ? 'one of your requests' : `${active.unread} of your requests`}. Open {active.unread === 1 ? 'it' : 'them'} below.
        </div>
      )}

      <div className={`grid gap-6 items-start ${firstVisit ? '' : 'lg:grid-cols-[minmax(340px,420px)_1fr]'}`}>
        {/* Requests list */}
        <div className={`${card} overflow-hidden ${firstVisit ? 'hidden' : detailOpen ? 'hidden lg:block' : ''}`}>
          <div className="border-b border-slate-800 px-4 py-3">
            <div className="flex gap-1.5 overflow-x-auto" role="tablist" aria-label="Filter requests">
              {FILTERS.map((f) => {
                const n = f.value === 'closed' ? undefined : counts[f.value];
                const on = filter === f.value;
                return (
                  <button
                    key={f.value}
                    role="tab"
                    aria-selected={on}
                    onClick={() => setFilter(f.value)}
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      on ? 'bg-sky-500/15 text-sky-300' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                    }`}
                  >
                    {f.label}
                    {n !== undefined && n > 0 && (
                      <span className={`rounded-full px-1.5 text-2xs ${f.value === 'pending' ? 'bg-amber-500/25 text-amber-200' : 'bg-slate-700/70 text-slate-300'}`}>{n}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {error && !rows && <LoadError message={error} title="Couldn't load your requests" onRetry={() => void (filter === 'closed' ? loadClosed() : load())} className="m-4" />}
          {loading && (
            <div className="space-y-2 p-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-[68px] animate-pulse rounded-xl bg-slate-800/50" />
              ))}
            </div>
          )}
          {rows && rows.length === 0 && (
            <div className="px-6 py-12 text-center">
              <Inbox className="mx-auto h-8 w-8 text-slate-500" />
              <p className="mt-3 font-medium text-slate-200">
                {filter === 'all' ? 'No open requests' : filter === 'closed' ? 'No closed requests' : `Nothing ${FILTERS.find((f) => f.value === filter)?.label.toLowerCase()}`}
              </p>
              <p className="mt-1 text-sm text-slate-400">{filter === 'all' ? 'When you send a request it shows here with every reply.' : 'Try another filter.'}</p>
            </div>
          )}
          {rows && rows.length > 0 && (
            <ul className="max-h-[calc(100vh-15rem)] divide-y divide-slate-800/80 overflow-y-auto">
              {rows.map((t) => (
                <TicketRow key={t.id} t={t} selected={ticketId === t.id} onOpen={() => open({ ticket: t.id })} />
              ))}
            </ul>
          )}
        </div>

        {/* Detail */}
        <div className={`min-w-0 ${detailOpen ? '' : 'hidden lg:block'}`}>
          {composing ? (
            <NewRequest
              key={presetTopic}
              initialTopic={presetTopic}
              onCancel={() => open({})}
              onCreated={(id) => {
                setFilter('all');
                void load();
                open({ ticket: id });
              }}
            />
          ) : ticketId ? (
            <Thread
              id={ticketId}
              onBack={() => open({})}
              onChanged={() => {
                void load();
                if (filter === 'closed') void loadClosed();
              }}
            />
          ) : (
            <Welcome onTopic={(topic) => open({ new: true, topic })} />
          )}
        </div>
      </div>
    </div>
  );
};

const TicketRow: React.FC<{ t: SupportTicketRow; selected: boolean; onOpen: () => void }> = ({ t, selected, onOpen }) => {
  const Icon = TOPIC_ICON[t.topic];
  const unread = t.mine && t.customerUnread;
  return (
    <li>
      <button onClick={onOpen} className={`relative flex w-full gap-3 px-5 py-4 text-left transition-colors ${selected ? 'bg-sky-500/10' : 'hover:bg-slate-800/40'}`}>
        {selected && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-sky-400" />}
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-400">
          <Icon className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`min-w-0 flex-1 truncate text-sm ${unread ? 'font-semibold text-white' : 'font-medium text-slate-200'}`}>{t.subject}</span>
            <span className="shrink-0 text-xs text-slate-400">{ago(t.updatedAt)}</span>
          </span>
          <span className="mt-1 flex items-center gap-2">
            <StatusPill status={t.status} />
            {unread && <span className="rounded-full bg-sky-500 px-1.5 py-0.5 text-2xs font-semibold text-white">New reply</span>}
            <span className="truncate text-xs text-slate-400">
              #{t.number}
              {!t.mine ? ` · ${t.requesterName}` : ''}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
};

/** The right pane before anything is picked: how support works and shortcuts to start. */
const Welcome: React.FC<{ onTopic: (t: SupportTopic) => void }> = ({ onTopic }) => (
  <div className={`${card} p-6 sm:p-8 space-y-8`}>
    <div>
      <h2 className="text-base font-semibold text-white">How can we help?</h2>
      <p className="mt-1 text-sm text-slate-400">Pick what it's about to start a request, or open one from the list.</p>
    </div>
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
      {TOPICS.map((t) => {
        const Icon = TOPIC_ICON[t.value];
        return (
          <button
            key={t.value}
            onClick={() => onTopic(t.value)}
            className="group flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/40 p-3 text-left transition-colors hover:border-sky-500/40 hover:bg-sky-500/5"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-300 group-hover:bg-sky-500/15 group-hover:text-sky-300">
              <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-slate-100">{t.label}</span>
              <span className="block text-xs text-slate-400">{t.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
    <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
      <div className="mb-3 text-xs font-semibold tracking-wide text-slate-400 uppercase">How it works</div>
      <ol className="grid gap-4 sm:grid-cols-3">
        {[
          { icon: Send, title: 'Send a request', body: 'Tell us what happened. Lead names or times help us find it fast.' },
          { icon: Mail, title: 'We reply', body: 'Answers show here and arrive by email. Reply from either place.' },
          { icon: CheckCircle2, title: 'Mark it solved', body: 'Fixed? Mark it solved. Solved requests close after 7 quiet days.' },
        ].map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sky-500/15 text-xs font-semibold text-sky-300">{i + 1}</span>
            <span>
              <span className="block text-sm font-medium text-slate-100">{s.title}</span>
              <span className="block text-xs text-slate-400">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
    <div className="flex items-start gap-2 text-xs text-slate-400">
      <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      We answer urgent problems within 4 hours, other problems within 1 business day, and questions within 3 days.
    </div>
  </div>
);

const Step: React.FC<{ n: number; title: string; hint?: string; done?: boolean; children: React.ReactNode }> = ({ n, title, hint, done, children }) => (
  <section className="flex gap-4">
    <div className="flex flex-col items-center">
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${done ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-300'}`}
      >
        {done ? <CheckCircle2 className="h-4 w-4" /> : n}
      </span>
      <span className="mt-2 w-px flex-1 bg-slate-800" />
    </div>
    <div className="min-w-0 flex-1 pb-6">
      <div className="text-sm font-semibold text-slate-100">{title}</div>
      {hint && <div className="text-xs text-slate-400">{hint}</div>}
      <div className="mt-3">{children}</div>
    </div>
  </section>
);

const NewRequest: React.FC<{ initialTopic: SupportTopic | ''; onCancel: () => void; onCreated: (id: string) => void }> = ({ initialTopic, onCancel, onCreated }) => {
  const [topic, setTopic] = useState<SupportTopic | ''>(initialTopic);
  const [impact, setImpact] = useState<SupportImpact>('problem');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const subjectOk = subject.trim().length >= 3;
  const messageOk = message.trim().length >= 10;
  const valid = !!topic && subjectOk && messageOk;

  const send = async () => {
    if (!valid || !topic) return;
    setSaving(true);
    try {
      const r = await supportApi.create({ topic, impact, subject: subject.trim(), message: message.trim(), page: lastAppPage() });
      toast.success(`Request #${r.number} sent. We'll reply ${REPLY_WITHIN[impact]}.`);
      supportChanged();
      onCreated(r.id);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
        <div className="flex items-center gap-2">
          <button onClick={onCancel} className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 lg:hidden" aria-label="Back">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h2 className="text-base font-semibold text-white">New request</h2>
        </div>
        <span className="text-xs text-slate-400">Takes about a minute</span>
      </div>
      <div className="px-6 pt-6">
        <Step n={1} title="What is it about?" done={!!topic}>
          <div className="grid gap-2 sm:grid-cols-2">
            {TOPICS.map((t) => {
              const Icon = TOPIC_ICON[t.value];
              const on = topic === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  onClick={() => setTopic(t.value)}
                  aria-pressed={on}
                  className={`flex items-start gap-3 rounded-xl border p-3 text-left transition-colors ${on ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/30' : 'border-slate-800 bg-slate-950/40 hover:border-slate-700'}`}
                >
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${on ? 'text-sky-300' : 'text-slate-400'}`} />
                  <span>
                    <span className="block text-sm font-medium text-slate-100">{t.label}</span>
                    <span className="block text-xs text-slate-400">{t.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </Step>
        <Step n={2} title="How much does it affect you?" hint="This sets how fast we answer." done>
          <div className="grid gap-2 sm:grid-cols-3">
            {IMPACTS.map((i) => {
              const on = impact === i.value;
              return (
                <button
                  key={i.value}
                  type="button"
                  onClick={() => setImpact(i.value)}
                  aria-pressed={on}
                  className={`rounded-xl border p-3 text-left transition-colors ${on ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/30' : 'border-slate-800 bg-slate-950/40 hover:border-slate-700'}`}
                >
                  <span className="block text-sm font-medium text-slate-100">{i.label}</span>
                  <span className="block text-xs text-slate-400">{i.hint}</span>
                  <span className={`mt-2 flex items-center gap-1 text-xs ${on ? 'text-sky-300' : 'text-slate-400'}`}>
                    <Clock className="h-3 w-3" /> Reply {REPLY_WITHIN[i.value]}
                  </span>
                </button>
              );
            })}
          </div>
        </Step>
        <Step n={3} title="Tell us the details" done={subjectOk && messageOk}>
          <div className="space-y-4">
            <label className="block">
              <span className="text-xs font-medium text-slate-300">Subject</span>
              <input
                className={`${field} mt-1.5`}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={200}
                placeholder="e.g. New Zillow leads are not arriving"
              />
            </label>
            <label className="block">
              <span className="flex items-center justify-between text-xs font-medium text-slate-300">
                <span>What happened?</span>
                <span className={`font-normal ${message.trim().length > 0 && !messageOk ? 'text-amber-400' : 'text-slate-400'}`}>
                  {message.trim().length > 0 && !messageOk ? `${10 - message.trim().length} more characters` : `${message.length.toLocaleString()} / 10,000`}
                </span>
              </span>
              <textarea
                className={`${field} mt-1.5 resize-y`}
                rows={7}
                maxLength={10_000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={'What happened, when, and what you expected.\nLead names, phone numbers or times help us find it fast.'}
              />
            </label>
            <p className="text-xs text-slate-400">Never include passwords or card numbers.</p>
          </div>
        </Step>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-6 py-4">
        <span className="text-xs text-slate-400">
          {valid ? `We'll reply ${REPLY_WITHIN[impact]}, here and by email.` : !topic ? 'Pick a topic to continue.' : 'Add a subject and a few words about what happened.'}
        </span>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button icon={<Send />} loading={saving} disabled={!valid} onClick={() => void send()}>
            Send request
          </Button>
        </div>
      </div>
    </div>
  );
};

/** Where a request is: sent, with RealtyVA, waiting on them, solved. */
const Progress: React.FC<{ status: SupportStatus }> = ({ status }) => {
  const steps = [
    { key: 'sent', label: 'Sent' },
    { key: 'open', label: 'With RealtyVA' },
    { key: 'pending', label: 'Awaiting you' },
    { key: 'resolved', label: 'Solved' },
  ];
  const at = status === 'closed' ? 3 : status === 'resolved' ? 3 : status === 'pending' ? 2 : 1;
  return (
    <ol className="flex items-center gap-1.5">
      {steps.map((s, i) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className={`flex items-center gap-1.5 text-xs font-medium ${i <= at ? (i === at ? 'text-sky-300' : 'text-slate-300') : 'text-slate-500'}`}>
            <span className={`h-2 w-2 rounded-full ${i < at ? 'bg-slate-400' : i === at ? 'bg-sky-400 ring-4 ring-sky-400/15' : 'bg-slate-700'}`} />
            {s.label}
          </span>
          {i < steps.length - 1 && <span className={`h-px w-4 sm:w-6 ${i < at ? 'bg-slate-500' : 'bg-slate-800'}`} />}
        </li>
      ))}
    </ol>
  );
};

const Thread: React.FC<{ id: string; onBack: () => void; onChanged: () => void }> = ({ id, onBack, onChanged }) => {
  const [data, setData] = useState<SupportThread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'send' | 'solve' | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setData(await supportApi.get(id));
      setError(null);
      supportChanged();
    } catch (e) {
      setError(messageFor(e));
    }
  }, [id]);

  useEffect(() => {
    setData(null);
    setText('');
    void load().then(onChanged);
    // onChanged refreshes the list's unread dot once the thread is read.
  }, [load]);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [data?.messages.length]);

  const act = async (kind: 'send' | 'solve') => {
    setBusy(kind);
    try {
      if (kind === 'send') {
        await supportApi.reply(id, text.trim());
        setText('');
        toast.success('Reply sent.');
      } else {
        await supportApi.resolve(id);
        toast.success('Marked as solved. Thanks for letting us know.');
      }
      await load();
      onChanged();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  if (error && !data)
    return (
      <div className="space-y-3">
        <BackLink onBack={onBack} />
        <LoadError message={error} title="Couldn't open this request" onRetry={() => void load()} />
      </div>
    );
  if (!data) return <div className={`${card} h-96 animate-pulse`} />;
  const t = data.ticket;
  const closed = t.status === 'closed';
  const Icon = TOPIC_ICON[t.topic];

  return (
    <div className="space-y-3">
      <div className="lg:hidden">
        <BackLink onBack={onBack} />
      </div>
      <div className={`${card} flex flex-col overflow-hidden`}>
        <div className="space-y-3 border-b border-slate-800 px-6 py-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-300">
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="break-words text-base font-semibold text-white">{t.subject}</h2>
                <div className="text-xs text-slate-400">
                  #{t.number} · {TOPIC_LABEL[t.topic]} · opened {when(t.createdAt)}
                  {!t.mine ? ` by ${t.requesterName}` : ''}
                </div>
              </div>
            </div>
            {(t.status === 'open' || t.status === 'pending') && (
              <Button size="sm" variant="secondary" icon={<CheckCircle2 />} loading={busy === 'solve'} onClick={() => void act('solve')}>
                Mark as solved
              </Button>
            )}
          </div>
          {closed ? <StatusPill status="closed" /> : <Progress status={t.status} />}
        </div>

        <div className="max-h-[calc(100vh-26rem)] min-h-[260px] space-y-4 overflow-y-auto bg-slate-950/30 px-6 py-5">
          {data.messages.map((m) =>
            m.authorType === 'system' ? (
              <div key={m.id} className="flex items-center gap-3 text-xs text-slate-400">
                <span className="h-px flex-1 bg-slate-800" />
                <span>
                  {m.body} · {when(m.createdAt)}
                </span>
                <span className="h-px flex-1 bg-slate-800" />
              </div>
            ) : m.authorType === 'staff' ? (
              <div key={m.id} className="flex gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30">
                  <LifeBuoy className="h-4 w-4" />
                </span>
                <div className="min-w-0 max-w-[85%]">
                  <div className="mb-1 flex items-center gap-2 text-xs">
                    <span className="font-semibold text-sky-200">{m.authorName}</span>
                    <span className="text-slate-400">{when(m.createdAt)}</span>
                  </div>
                  <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tl-sm border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-sm text-slate-100">
                    {m.body}
                  </div>
                </div>
              </div>
            ) : (
              <div key={m.id} className="flex justify-end">
                <div className="min-w-0 max-w-[85%]">
                  <div className="mb-1 flex items-center justify-end gap-2 text-xs">
                    <span className="text-slate-400">{when(m.createdAt)}</span>
                    <span className="font-semibold text-slate-200">{m.mine ? 'You' : m.authorName}</span>
                  </div>
                  <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm border border-slate-700 bg-slate-800/70 px-4 py-2.5 text-sm text-slate-100">
                    {m.body}
                  </div>
                </div>
              </div>
            ),
          )}
          {t.status === 'open' && (
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Clock className="h-3.5 w-3.5" /> The RealtyVA team has your message. We'll reply here and email you.
            </div>
          )}
          <div ref={end} />
        </div>

        <div className="border-t border-slate-800 px-6 py-4">
          {closed ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-slate-400">This request is closed. Need more help? Start a new one and mention #{t.number}.</span>
            </div>
          ) : (
            <>
              {t.status === 'pending' && <div className="mb-2 text-xs font-medium text-amber-300">RealtyVA is waiting for your reply.</div>}
              <textarea
                className={`${field} resize-y`}
                rows={3}
                maxLength={10_000}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) void act('send');
                }}
                placeholder={t.status === 'resolved' ? 'Still not right? Reply and we’ll reopen it.' : 'Write a reply…'}
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-slate-400">Ctrl + Enter to send</span>
                <Button icon={<Send />} loading={busy === 'send'} disabled={!text.trim()} onClick={() => void act('send')}>
                  {t.status === 'resolved' ? 'Reply and reopen' : 'Send reply'}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const BackLink: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <button onClick={onBack} className="flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200">
    <ArrowLeft className="h-4 w-4" /> All requests
  </button>
);
