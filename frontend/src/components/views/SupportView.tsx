import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, Bug, CheckCircle2, Clock, CreditCard, HelpCircle, Inbox, LifeBuoy, Mail, MessageSquare, Plug, Send, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { toast } from 'react-toastify';
import { Button } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { Select } from '../common/Select';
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

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
};

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayKey = (iso: string) => new Date(iso).toDateString();
const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
};
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

const StatusPill: React.FC<{ status: SupportStatus }> = ({ status }) => (
  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${STATUS_INFO[status].tone}`}>{STATUS_INFO[status].label}</span>
);

type Tab = 'active' | 'closed';

/**
 * Help & support: write to the RealtyVA team and follow the conversation. Replies arrive here and by
 * email. The URL holds what is open (?ticket=<id>, ?new=1[&topic=]) so the link in the email lands on it.
 * Someone who has never written in sees the form straight away; after that, their requests.
 */
export const SupportView: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const ticketId = params.get('ticket');
  const composing = params.get('new') === '1';
  const presetTopic = (TOPICS.find((t) => t.value === params.get('topic'))?.value ?? '') as SupportTopic | '';
  const [tab, setTab] = useState<Tab>('active');
  const [active, setActive] = useState<SupportList | null>(null);
  const [closed, setClosed] = useState<SupportList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [a, c] = await Promise.all([supportApi.list('active'), supportApi.list('closed')]);
      setActive(a);
      setClosed(c);
      setError(null);
    } catch (e) {
      setError(messageFor(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = (patch: { ticket?: string | null; new?: boolean; topic?: SupportTopic }) =>
    setParams((cur) => {
      const next = new URLSearchParams(cur);
      for (const k of ['ticket', 'new', 'topic']) next.delete(k);
      if (patch.ticket) next.set('ticket', patch.ticket);
      if (patch.new) next.set('new', '1');
      if (patch.topic) next.set('topic', patch.topic);
      return next;
    });

  const loaded = !!active && !!closed;
  const rows = tab === 'closed' ? closed?.tickets : active?.tickets;
  const total = loaded ? active.tickets.length + closed.tickets.length : 0;
  // Left side: the request picked, the form if asked for, else the latest open request, else the form.
  const latest = active?.tickets[0]; // newest first, same order as the list
  // A closed request shows only under Closed; under Open it is the top open request, or the form when there is none.
  const inClosed = !!ticketId && !!closed?.tickets.some((x) => x.id === ticketId);
  const shownId = composing ? null : ticketId ? ticketId : (latest?.id ?? null);

  // A link straight to a closed request (e.g. from email) lands on the Closed list.
  useEffect(() => {
    if (inClosed) setTab('closed');
  }, [ticketId, inClosed]);

  const created = (id: string) => {
    setTab('active');
    void load();
    open({ ticket: id });
  };

  return (
    <div className="p-4 sm:p-5 max-w-7xl mx-auto text-slate-100 space-y-4 lg:flex lg:h-[calc(100%+var(--dock-space,0px))] lg:mb-[calc(var(--dock-space,0px)*-1)] lg:flex-col lg:space-y-0 lg:gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Help &amp; Support</h2>
          <p className="text-xs text-slate-400">
            Ask the RealtyVA team anything. We reply here and by email.
            {active?.seesWholeOffice ? ' You see every request from your office.' : ''}
          </p>
        </div>
        {loaded && shownId && (
          <Button className="px-5 shadow-md shadow-sky-500/20" onClick={() => open({ new: true })}>
            New request
          </Button>
        )}
      </div>

      {active && active.unread > 0 && (
        <div className="flex items-center gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-sm text-sky-200">
          <Mail className="h-4 w-4 shrink-0" />
          RealtyVA replied to {active.unread === 1 ? 'one of your requests' : `${active.unread} of your requests`}. Open it from Your requests.
        </div>
      )}

      <div className="grid items-start gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-stretch">
        {/* Main: the form, or the request that is open. */}
        <div className="min-w-0 lg:min-h-0 lg:overflow-y-auto custom-scrollbar thin-scrollbar">
          {!loaded && !error ? (
            <div className={`${card} h-96 animate-pulse lg:h-full`} />
          ) : shownId ? (
            <Thread key={shownId} id={shownId} onBack={() => open({})} onChanged={() => void load()} onClosed={() => open({ ticket: shownId })} />
          ) : (
            <NewRequest key={presetTopic} initialTopic={presetTopic} onCreated={created} />
          )}
        </div>

        {/* Your requests: always shown, empty until the first one is sent. */}
        <aside className={`${card} flex flex-col overflow-hidden lg:min-h-0 lg:mb-[var(--dock-space,0px)]`}>
          <div className="space-y-3 border-b border-slate-800 px-4 pt-3.5 pb-3">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Your requests</h3>
              {loaded && total > 0 && <span className="text-xs text-slate-400">{total} total</span>}
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-950/60 p-1" role="tablist" aria-label="Requests">
              {(['active', 'closed'] as const).map((v) => {
                const on = tab === v;
                const n = (v === 'active' ? active : closed)?.tickets.length ?? 0;
                return (
                  <button
                    key={v}
                    role="tab"
                    aria-selected={on}
                    onClick={() => {
                      setTab(v);
                      // Back to Open: show its top request, or the form when there is none.
                      if (v === 'active') open({});
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors ${on ? 'bg-slate-800 text-white shadow' : 'text-slate-400 hover:text-slate-200'}`}
                  >
                    {v === 'active' ? 'Open' : 'Closed'}
                    <span className={`min-w-[1.25rem] rounded-full px-1.5 text-2xs ${on ? 'bg-sky-500/20 text-sky-300' : 'bg-slate-800 text-slate-400'}`}>{n}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {error && !loaded ? (
            <LoadError message={error} title="Couldn't load your requests" onRetry={() => void load()} className="m-3" />
          ) : !loaded ? (
            <div className="space-y-2 p-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-lg bg-slate-800/50" />
              ))}
            </div>
          ) : rows && rows.length > 0 ? (
            <ul className="max-h-[60vh] min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5 lg:max-h-none custom-scrollbar thin-scrollbar">
              {rows.map((t) => (
                <TicketRow key={t.id} t={t} selected={shownId === t.id} onOpen={() => open({ ticket: t.id })} />
              ))}
            </ul>
          ) : (
            <div className="px-5 py-10 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-slate-800/70">
                <Inbox className="h-5 w-5 text-slate-400" />
              </span>
              <p className="mt-3 text-sm font-medium text-slate-200">{total === 0 ? 'No requests yet' : tab === 'active' ? 'No open requests' : 'No closed requests'}</p>
              <p className="mt-1 text-xs text-slate-400">{total === 0 ? 'Requests you send show up here with every reply.' : 'Nothing to show in this list.'}</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

/** The icon tint for a request in the list, by where it stands. */
const STATUS_ICON_TONE: Record<SupportStatus, string> = {
  open: 'bg-sky-500/15 text-sky-300',
  pending: 'bg-amber-500/15 text-amber-300',
  resolved: 'bg-emerald-500/15 text-emerald-300',
  closed: 'bg-slate-800 text-slate-400',
};

const STATUS_DOT: Record<SupportStatus, string> = {
  open: 'bg-sky-400',
  pending: 'bg-amber-400',
  resolved: 'bg-emerald-400',
  closed: 'bg-slate-500',
};

const TicketRow: React.FC<{ t: SupportTicketRow; selected: boolean; onOpen: () => void }> = ({ t, selected, onOpen }) => {
  const Icon = TOPIC_ICON[t.topic];
  const unread = t.mine && t.customerUnread;
  return (
    <li>
      <button
        onClick={onOpen}
        aria-current={selected ? 'true' : undefined}
        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${selected ? 'bg-sky-500/10 ring-1 ring-sky-500/40' : 'hover:bg-slate-800/50'}`}
      >
        <span className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${STATUS_ICON_TONE[t.status]}`}>
          <Icon className="h-4 w-4" />
          {unread && <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-sky-400 ring-2 ring-slate-900" aria-label="New reply" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`min-w-0 flex-1 truncate text-sm ${unread ? 'font-semibold text-white' : 'font-medium text-slate-100'}`}>{t.subject}</span>
            <span className="shrink-0 text-2xs text-slate-500">{ago(t.updatedAt)}</span>
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-slate-400">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[t.status]}`} />
            <span className="shrink-0">{unread ? 'New reply' : STATUS_INFO[t.status].label}</span>
            <span className="text-slate-600">·</span>
            <span className="truncate">{!t.mine ? t.requesterName : TOPIC_LABEL[t.topic]}</span>
          </span>
        </span>
      </button>
    </li>
  );
};

const NewRequest: React.FC<{
  initialTopic: SupportTopic | '';
  onCreated: (id: string) => void;
}> = ({ initialTopic, onCreated }) => {
  const [topic, setTopic] = useState<SupportTopic | ''>(initialTopic);
  const [impact, setImpact] = useState<SupportImpact>('question');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const subjectOk = subject.trim().length >= 3;
  const messageOk = message.trim().length >= 10;
  const valid = !!topic && subjectOk && messageOk;
  const topicHint = TOPICS.find((t) => t.value === topic)?.hint;

  const send = async () => {
    if (!valid || !topic) return;
    setSaving(true);
    try {
      const r = await supportApi.create({
        topic,
        impact,
        subject: subject.trim(),
        message: message.trim(),
        page: lastAppPage(),
      });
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
    <form
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="flex items-center gap-2 border-b border-slate-800 px-5 py-3.5">
        <div>
          <h2 className="text-base font-semibold text-white">How can we help?</h2>
          <p className="text-xs text-slate-400">Tell us what you need and the RealtyVA team will reply here and by email.</p>
        </div>
      </div>

      <div className="space-y-4 px-5 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-medium text-slate-300">What is it about?</span>
            <Select className={`${field} mt-1.5`} value={topic} onChange={(e) => setTopic(e.target.value as SupportTopic)} required>
              <option value="" disabled>
                Choose a topic
              </option>
              {TOPICS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
            {topicHint && <span className="mt-1 block text-xs text-slate-400">{topicHint}</span>}
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-300">How urgent is it?</span>
            <Select className={`${field} mt-1.5`} value={impact} onChange={(e) => setImpact(e.target.value as SupportImpact)}>
              {IMPACTS.map((i) => (
                <option key={i.value} value={i.value}>
                  {i.label}
                </option>
              ))}
            </Select>
            <span className="mt-1 flex items-center gap-1 text-xs text-slate-400">
              <Clock className="h-3 w-3" /> We reply {REPLY_WITHIN[impact]}
            </span>
          </label>
        </div>

        <label className="block">
          <span className="text-xs font-medium text-slate-300">Subject</span>
          <input className={`${field} mt-1.5`} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} placeholder="e.g. New Zillow leads are not arriving" />
        </label>

        <label className="block">
          <span className="flex items-center justify-between text-xs font-medium text-slate-300">
            <span>Details</span>
            {message.trim().length > 0 && !messageOk && <span className="font-normal text-amber-400">{10 - message.trim().length} more characters</span>}
          </span>
          <textarea
            className={`${field} mt-1.5 resize-y`}
            rows={5}
            maxLength={10_000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={'What happened, when, and what you expected.\nLead names, phone numbers or times help us find it fast.'}
          />
          <span className="mt-1 block text-xs text-slate-400">Never include passwords or card numbers.</span>
        </label>
      </div>

      <div className="flex justify-end gap-2 border-t border-slate-800 px-5 py-3">
        <Button type="submit" icon={<Send />} loading={saving} disabled={!valid}>
          Send request
        </Button>
      </div>
    </form>
  );
};

const Thread: React.FC<{
  id: string;
  onBack: () => void;
  onChanged: () => void;
  onClosed: () => void;
}> = ({ id, onBack, onChanged, onClosed }) => {
  const [data, setData] = useState<SupportThread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'send' | 'solve' | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // The reply box grows with what is typed, up to a few lines, then scrolls.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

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
  useEffect(() => {
    // Jump to the newest message inside the chat only, so the page itself does not move.
    const el = end.current?.parentElement;
    if (el) el.scrollTop = el.scrollHeight;
  }, [data?.messages.length]);

  const act = async (kind: 'send' | 'solve') => {
    if (kind === 'solve' && !window.confirm('Mark this request as solved? It will be closed and you won’t be able to reply to it.')) return;
    setBusy(kind);
    try {
      if (kind === 'send') {
        await supportApi.reply(id, text.trim());
        setText('');
        toast.success('Reply sent.');
      } else {
        await supportApi.resolve(id);
        toast.success('Marked as solved and closed. Thanks for letting us know.');
      }
      await load();
      onChanged();
      // Solved by them means closed: keep it on screen, now under Closed.
      if (kind === 'solve') onClosed();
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
  if (!data) return <div className={`${card} h-96 animate-pulse lg:h-full`} />;
  const t = data.ticket;
  const closed = t.status === 'closed';
  const Icon = TOPIC_ICON[t.topic];
  const live = t.status === 'open' || t.status === 'pending';

  return (
    <div className={`${card} flex h-[calc(100dvh-10.5rem)] min-h-[420px] flex-col overflow-hidden lg:h-full lg:min-h-0`}>
      {/* Header: what it is and where it stands. */}
      <div className="shrink-0 border-b border-slate-800 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-base font-semibold leading-snug text-white">{t.subject}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-400">
              <StatusPill status={t.status} />
              <span className="font-medium text-slate-300">#{t.number}</span>
              <span className="flex items-center gap-1">
                <Icon className="h-3.5 w-3.5" />
                {TOPIC_LABEL[t.topic]}
              </span>
              <span>
                Opened {when(t.createdAt)}
                {!t.mine ? ` by ${t.requesterName}` : ''}
              </span>
            </div>
          </div>
          {live && (
            <Button size="sm" variant="secondary" icon={<CheckCircle2 />} loading={busy === 'solve'} onClick={() => void act('solve')}>
              Mark as solved
            </Button>
          )}
        </div>
      </div>

      {/* Conversation, split by day. */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-950/30 px-4 py-3 custom-scrollbar thin-scrollbar">
        {data.messages.map((m, i) => {
          const prev = data.messages[i - 1];
          const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
          return (
            <React.Fragment key={m.id}>
              {newDay && (
                <div className="flex items-center gap-3 text-2xs font-medium uppercase tracking-wide text-slate-500">
                  <span className="h-px flex-1 bg-slate-800" />
                  {dayLabel(m.createdAt)}
                  <span className="h-px flex-1 bg-slate-800" />
                </div>
              )}
              {m.authorType === 'system' ? (
                <div className="flex justify-center">
                  <span className="rounded-full border border-slate-800 bg-slate-900 px-3 py-1 text-xs text-slate-400">
                    {m.body} · {time(m.createdAt)}
                  </span>
                </div>
              ) : m.authorType === 'staff' ? (
                <div className="flex gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/30">
                    <LifeBuoy className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 max-w-[80%]">
                    <div className="mb-1 flex items-center gap-2 text-xs">
                      <span className="font-semibold text-sky-200">{m.authorName}</span>
                      <span className="rounded bg-sky-500/15 px-1.5 py-px text-2xs font-medium text-sky-300">RealtyVA team</span>
                      <span className="text-slate-500">{time(m.createdAt)}</span>
                    </div>
                    <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tl-sm border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-sm leading-relaxed text-slate-100">{m.body}</div>
                  </div>
                </div>
              ) : (
                <div className="flex justify-end gap-2.5">
                  <div className="min-w-0 max-w-[80%]">
                    <div className="mb-1 flex items-center justify-end gap-2 text-xs">
                      <span className="text-slate-500">{time(m.createdAt)}</span>
                      <span className="font-semibold text-slate-200">{m.mine ? 'You' : m.authorName}</span>
                    </div>
                    <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm border border-slate-700 bg-slate-800/70 px-4 py-2.5 text-sm leading-relaxed text-slate-100">{m.body}</div>
                  </div>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-700 text-xs font-semibold text-slate-200">{initials(m.mine ? 'You' : m.authorName)}</span>
                </div>
              )}
            </React.Fragment>
          );
        })}
        {STATUS_NOTE[t.status] && (
          <p className={`flex items-center justify-center gap-1.5 pt-1 text-2xs ${STATUS_NOTE[t.status]!.tone}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[t.status]}`} />
            {STATUS_NOTE[t.status]!.text}
          </p>
        )}
        <div ref={end} />
      </div>

      {/* Reply box: one row, grows as you type. */}
      <div className="shrink-0 border-t border-slate-800 px-4 py-2.5">
        {closed ? (
          <p className="text-center text-xs text-slate-400">Closed. Need more help? Start a new request and mention #{t.number}.</p>
        ) : (
          <div className="flex items-end gap-2 rounded-xl border border-slate-700 bg-slate-950/60 py-1.5 pr-1.5 pl-3 transition-colors focus-within:border-sky-500 focus-within:ring-2 focus-within:ring-sky-500/20">
            <textarea
              ref={box}
              className="block max-h-32 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none"
              rows={1}
              maxLength={10_000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) void act('send');
              }}
              placeholder={t.status === 'resolved' ? 'Reply to reopen…' : 'Write a reply…'}
              aria-label="Reply"
            />
            <Button size="sm" icon={<Send />} loading={busy === 'send'} disabled={!text.trim()} onClick={() => void act('send')} title="Send (Ctrl + Enter)">
              {t.status === 'resolved' ? 'Reopen' : 'Send'}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

/** A short line under the last message saying where the request stands. */
const STATUS_NOTE: Partial<Record<SupportStatus, { text: string; tone: string }>> = {
  open: { text: 'Our team will reply here and by email', tone: 'text-slate-400' },
  pending: { text: 'Waiting for your reply', tone: 'text-amber-300' },
  resolved: { text: 'Marked solved · reply to reopen', tone: 'text-emerald-300' },
};

const BackLink: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <button onClick={onBack} className="flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200">
    <ArrowLeft className="h-4 w-4" /> Back
  </button>
);
