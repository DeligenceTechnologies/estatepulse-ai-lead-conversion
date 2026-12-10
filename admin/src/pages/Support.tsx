import {ArrowLeft, CheckCircle2, Inbox, Search, Send} from 'lucide-react';
import {useMemo, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, Empty, Input, PageHeader, Segmented, Select, useToast} from '@/components/ui';
import {tickets as SEED, type Priority, type Ticket, type TicketStatus} from '@/data/seed';
import {ago, cx, dateTime} from '@/lib/format';
import {PriorityBadge, TicketPill} from './shared';

const PRI: Record<Priority, number> = {urgent: 0, high: 1, normal: 2, low: 3};
const MACROS = [
  'Thanks for reaching out — I’m looking into this now and will update you shortly.',
  'I’ve retried the charge and it went through. Your SMS and follow-ups are active again.',
  'Could you send a screenshot of the error and the time it happened? That helps us trace it.',
];

export const Support = () => {
  const [params] = useSearchParams();
  const toast = useToast();
  const [list, setList] = useState(SEED);
  const [filter, setFilter] = useState<'open' | 'pending' | 'resolved' | 'all'>('open');
  const [topic, setTopic] = useState<'all' | Ticket['topic']>('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(() => params.get('t') ?? (window.innerWidth >= 1024 ? SEED.find((x) => x.priority === 'urgent' && x.status === 'open')?.id ?? null : null));
  const [reply, setReply] = useState('');

  const rows = useMemo(
    () =>
      list
        .filter((t) => (filter === 'all' || t.status === filter) && (topic === 'all' || t.topic === topic) && (!q || `${t.subject} ${t.orgName} ${t.from}`.toLowerCase().includes(q.toLowerCase())))
        .sort((a, b) => PRI[a.priority] - PRI[b.priority] || b.updatedAt.localeCompare(a.updatedAt)),
    [list, filter, topic, q],
  );
  const t = list.find((x) => x.id === sel) ?? null;
  const patch = (id: string, p: Partial<Ticket>) => setList((l) => l.map((x) => (x.id === id ? {...x, ...p} : x)));

  const send = (status: TicketStatus) => {
    if (!t || !reply.trim()) return;
    const now = '2026-12-10T10:30:00Z';
    patch(t.id, {status, updatedAt: now, thread: [...t.thread, {from: 'admin', author: 'Rohit (Support)', body: reply.trim(), at: now}]});
    setReply('');
    toast(status === 'resolved' ? 'Reply sent and ticket resolved' : 'Reply sent');
  };

  const counts = (s: TicketStatus) => list.filter((x) => x.status === s).length;

  return (
    <>
      <PageHeader
        title="Support"
        sub={`${counts('open')} open · ${counts('pending')} waiting on customer · median first reply 38m`}
        actions={
          <Segmented
            value={filter}
            onChange={setFilter}
            options={[
              {value: 'open', label: `Open (${counts('open')})`},
              {value: 'pending', label: 'Pending'},
              {value: 'resolved', label: 'Resolved'},
              {value: 'all', label: 'All'},
            ]}
          />
        }
      />
      <Card pad={false} className="grid h-[calc(100vh-13rem)] min-h-[520px] overflow-hidden lg:grid-cols-[380px_1fr]">
        <div className={cx('flex min-h-0 flex-col border-line lg:border-r', t && 'hidden lg:flex')}>
          <div className="space-y-2 border-b border-line p-3">
            <Input icon={<Search size={15} />} placeholder="Search tickets…" value={q} onChange={(e) => setQ(e.target.value)} />
            <Select
              label="Topic"
              value={topic}
              onChange={setTopic}
              className="w-full"
              options={[{value: 'all', label: 'All topics'}, ...(['Billing', 'Integrations', 'SMS & calls', 'AI assistant', 'Account', 'Bug'] as const).map((x) => ({value: x, label: x}))]}
            />
          </div>
          <ul className="flex-1 overflow-y-auto">
            {rows.length === 0 && <Empty icon={<Inbox size={20} />} title="Inbox zero" body="No tickets match this view." />}
            {rows.map((x) => (
              <li key={x.id}>
                <button
                  onClick={() => setSel(x.id)}
                  className={cx('w-full border-b border-line/70 px-4 py-3 text-left transition-colors', sel === x.id ? 'bg-brand-soft' : 'hover:bg-surface-2')}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-fg-muted">{x.orgName}</span>
                    <span className="text-[11px] whitespace-nowrap text-fg-subtle">{ago(x.updatedAt)}</span>
                  </div>
                  <div className={cx('mt-0.5 truncate text-sm', x.status === 'open' ? 'font-semibold text-fg' : 'text-fg-body')}>{x.subject}</div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <PriorityBadge p={x.priority} />
                    <Badge>{x.topic}</Badge>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className={cx('flex min-h-0 flex-col', !t && 'hidden lg:flex')}>
          {!t ? (
            <div className="flex flex-1 items-center justify-center">
              <Empty icon={<Inbox size={20} />} title="Pick a ticket" body="Select a conversation on the left to read and reply." />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0">
                  <button onClick={() => setSel(null)} className="mb-2 flex items-center gap-1 text-xs text-fg-muted lg:hidden">
                    <ArrowLeft size={13} /> Back
                  </button>
                  <h2 className="font-semibold text-fg">{t.subject}</h2>
                  <div className="mt-1 text-[13px] text-fg-subtle">
                    {t.from} · {t.email} · {t.orgName}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <TicketPill status={t.status} />
                  <PriorityBadge p={t.priority} />
                  {t.status !== 'resolved' && (
                    <Button size="sm" icon={<CheckCircle2 size={14} />} onClick={() => (patch(t.id, {status: 'resolved'}), toast('Ticket resolved'))}>
                      Resolve
                    </Button>
                  )}
                </div>
              </div>
              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5">
                {t.thread.map((m, i) => (
                  <div key={i} className={cx('flex gap-3', m.from === 'admin' && 'flex-row-reverse')}>
                    <Avatar name={m.author} size={30} />
                    <div className={cx('max-w-[78%] rounded-xl px-4 py-2.5', m.from === 'admin' ? 'bg-brand-soft' : 'bg-surface-2')}>
                      <div className="mb-1 flex items-center gap-2 text-xs">
                        <span className="font-semibold text-fg">{m.author}</span>
                        <span className="text-fg-subtle">{dateTime(m.at)}</span>
                      </div>
                      <p className="text-sm whitespace-pre-wrap text-fg-body">{m.body}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="border-t border-line p-4">
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {MACROS.map((m) => (
                    <button key={m} onClick={() => setReply(m)} className="max-w-60 truncate rounded-full border border-line px-2.5 py-1 text-xs text-fg-muted hover:border-line-strong hover:text-fg">
                      {m}
                    </button>
                  ))}
                </div>
                <textarea
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && send('pending')}
                  rows={3}
                  placeholder={`Reply to ${t.from.split(' ')[0]}…  (Ctrl+Enter to send)`}
                  className="w-full resize-none rounded-lg border border-line bg-surface-2 p-3 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500"
                />
                <div className="mt-2 flex justify-end gap-2">
                  <Button disabled={!reply.trim()} onClick={() => send('resolved')}>
                    Send and resolve
                  </Button>
                  <Button variant="primary" icon={<Send size={14} />} disabled={!reply.trim()} onClick={() => send('pending')}>
                    Send
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </Card>
    </>
  );
};
