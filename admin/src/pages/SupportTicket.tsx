import {Building2, ExternalLink, Globe, Lock, MessageSquareText, Send, Sparkles, StickyNote, User, UserCheck} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {Badge, Button, Card, Drawer, Empty, Input, KV, Menu, Segmented, Select, Toggle, useToast} from '@/components/ui';
import {ApiError, apiFetch} from '@/lib/api';
import {cx, dateTime, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {PRIORITY, slaText, STATUS, supportApi, TOPIC, type Macro, type Member, type TicketDetail, type TicketPriority, type TicketStatus, type TicketTopic} from '@/lib/support';
import {Notice} from './NangoForms';

const STATUS_OPTIONS = (Object.keys(STATUS) as TicketStatus[]).map((s) => ({value: s, label: STATUS[s].label}));
const PRIORITY_OPTIONS = (['urgent', 'high', 'normal', 'low'] as TicketPriority[]).map((p) => ({value: p, label: PRIORITY[p].label}));
const TOPIC_OPTIONS = (Object.keys(TOPIC) as TicketTopic[]).map((t) => ({value: t, label: TOPIC[t]}));
const AFTER_REPLY: {value: TicketStatus; label: string}[] = [
  {value: 'pending', label: 'Send · awaiting customer'},
  {value: 'resolved', label: 'Send · mark solved'},
  {value: 'open', label: 'Send · keep open'},
];

const SLA_TONE: Record<string, string> = {overdue: 'text-bad-ink', due_soon: 'text-warn-ink', late: 'text-warn-ink', met: 'text-good-ink', on_track: 'text-fg-muted', none: 'text-fg-subtle'};

/** One ticket: its thread, the reply box and who the customer is. */
export const TicketPane = ({id, onChanged, onSelect}: {id: string; onChanged: () => void; onSelect: (id: string) => void}) => {
  const {data: loaded, error, reload} = useApiGet<TicketDetail>(`/admin/support/tickets/${id}`, 'Could not load the ticket.');
  const {data: macros} = useApiGet<Macro[]>('/admin/support/macros', 'Could not load saved replies.');
  const [data, setData] = useState<TicketDetail | null>(null);
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [after, setAfter] = useState<TicketStatus>('pending');
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const end = useRef<HTMLDivElement>(null);
  const me = useApiGet<{id: string}>('/admin/me', '');

  useEffect(() => setData(loaded), [loaded]);
  useEffect(() => {
    setText('');
    setMode('reply');
    setAfter('pending');
  }, [id]);
  useEffect(() => end.current?.scrollIntoView({block: 'end'}), [data?.messages.length]);

  if (error && !data) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Card className="h-96 animate-pulse" children={null} />;
  const {ticket: t, organization: org, requester} = data;

  const run = async (key: string, fn: () => Promise<TicketDetail>, done: string) => {
    setBusy(key);
    try {
      setData(await fn());
      toast(done);
      onChanged();
      return true;
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'That did not work. Try again.', 'bad');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    const message = text.trim();
    if (!message) return;
    const ok = await run(
      'send',
      () => supportApi.reply(id, mode === 'note' ? {message, internal: true} : {message, status: after}),
      mode === 'note' ? 'Note added.' : after === 'resolved' ? 'Reply sent and marked solved.' : 'Reply sent: the customer is emailed.',
    );
    if (ok) setText('');
  };

  const closed = t.status === 'closed';

  return (
    <div className="grid gap-4 2xl:grid-cols-[1fr_300px]">
      <Card pad={false} className="flex min-h-[560px] flex-col">
        <div className="border-b border-line p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-fg-subtle">
                #{t.number} · {t.source === 'app' ? 'from the app' : t.source === 'website' ? 'from a website enquiry' : `opened by ${t.context.openedBy ?? 'staff'}`} · {dateTime(t.createdAt)}
              </div>
              <h2 className="mt-0.5 text-lg font-semibold break-words text-fg">{t.subject}</h2>
              <div className="mt-1 text-sm text-fg-muted">
                {t.requesterName} ·{' '}
                <Link className="text-brand-ink hover:underline" to={`/organizations/${t.organization.id}`}>
                  {t.organization.name}
                </Link>
              </div>
            </div>
            <div className={cx('text-xs font-medium', SLA_TONE[t.sla])}>{slaText(t)}</div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
            <Control label="Status">
              <Select
                label="Status"
                value={t.status}
                options={STATUS_OPTIONS}
                onChange={(status) => void run('status', () => supportApi.update(id, {status}), `Marked ${STATUS[status].label.toLowerCase()}.`)}
              />
            </Control>
            <Control label="Priority">
              <Select label="Priority" value={t.priority} options={PRIORITY_OPTIONS} onChange={(priority) => void run('priority', () => supportApi.update(id, {priority}), 'Priority changed.')} />
            </Control>
            <Control
              label="Assigned to"
              action={
                me.data && t.assigneeId !== me.data.id ? (
                  <button
                    className="flex items-center gap-1 text-brand-ink hover:underline"
                    onClick={() => void run('assign', () => supportApi.update(id, {assigneeId: me.data!.id}), 'Assigned to you.')}
                  >
                    <UserCheck size={11} /> Take it
                  </button>
                ) : null
              }
            >
              <Select
                label="Assignee"
                value={t.assigneeId ?? ''}
                options={[{value: '', label: 'Unassigned'}, ...data.staff.map((s) => ({value: s.id, label: s.name}))]}
                onChange={(v) => void run('assign', () => supportApi.update(id, {assigneeId: v || null}), v ? 'Assigned.' : 'Unassigned.')}
              />
            </Control>
            <Control label="Topic">
              <Select label="Topic" value={t.topic} options={TOPIC_OPTIONS} onChange={(topic) => void run('topic', () => supportApi.update(id, {topic}), 'Topic changed.')} />
            </Control>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4" style={{maxHeight: 560}}>
          {data.messages.map((m) => (
            <Bubble key={m.id} m={m} />
          ))}
          <div ref={end} />
        </div>

        <div className="border-t border-line p-4">
          {closed ? (
            <Notice tone="info">This ticket is closed. The customer opens a new request to continue; set the status back to Open to reply here.</Notice>
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  value={mode}
                  onChange={setMode}
                  options={[
                    {value: 'reply', label: 'Reply to customer'},
                    {value: 'note', label: 'Internal note'},
                  ]}
                />
                {macros && macros.length > 0 && (
                  <Menu
                    trigger={(toggle) => (
                      <Button size="sm" variant="ghost" icon={<Sparkles size={14} />} onClick={toggle}>
                        Saved replies
                      </Button>
                    )}
                    items={macros.map((m) => ({label: m.title, onClick: () => setText((cur) => (cur.trim() ? `${cur.trimEnd()}\n\n${m.body}` : m.body))}))}
                  />
                )}
              </div>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void send();
                }}
                rows={5}
                maxLength={10_000}
                placeholder={mode === 'note' ? 'Only RealtyVA staff see notes. Never emailed.' : `Reply to ${t.requesterName.split(' ')[0]}. They see it in the app and get an email.`}
                className={cx(
                  'w-full resize-y rounded-lg border px-3 py-2 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500',
                  mode === 'note' ? 'border-warn/40 bg-warn-soft/40' : 'border-line bg-surface-2',
                )}
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-fg-subtle">Ctrl + Enter to send</span>
                <div className="flex items-center gap-2">
                  {mode === 'reply' && <Select label="After sending" value={after} options={AFTER_REPLY} onChange={setAfter} className="w-56" />}
                  <Button icon={mode === 'note' ? <StickyNote size={14} /> : <Send size={14} />} loading={busy === 'send'} disabled={!text.trim()} onClick={() => void send()}>
                    {mode === 'note' ? 'Add note' : 'Send'}
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </Card>

      <div className="space-y-4">
        <Card>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
            <User size={15} className="text-fg-subtle" /> Customer
          </div>
          {requester ? (
            <dl className="space-y-0.5 text-sm">
              <KV k="Name">
                <Link className="text-brand-ink hover:underline" to={`/users/${requester.id}`}>
                  {requester.name}
                </Link>
              </KV>
              <KV k="Email">
                <a className="break-all hover:underline" href={`mailto:${requester.email}`}>
                  {requester.email}
                </a>
              </KV>
              <KV k="Role">{requester.roles.join(', ') || '—'}</KV>
              <KV k="Last sign-in">{timeAgo(requester.lastLoginAt)}</KV>
              {(requester.status !== 'active' || org?.requesterSuspended) && (
                <KV k="Account">
                  <Badge tone="bad">{org?.requesterSuspended ? 'Suspended' : requester.status}</Badge>
                </KV>
              )}
            </dl>
          ) : (
            <p className="text-sm text-fg-muted">
              {t.requesterName} ({t.requesterEmail}) no longer has an account.
            </p>
          )}
        </Card>

        {org && (
          <Card>
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                <Building2 size={15} className="text-fg-subtle" /> Office
              </span>
              <Link to={`/organizations/${org.id}`} className="text-fg-subtle hover:text-fg" aria-label="Open organization">
                <ExternalLink size={14} />
              </Link>
            </div>
            <dl className="space-y-0.5 text-sm">
              <KV k="Name">{org.name}</KV>
              <KV k="Plan">
                {org.subscription?.plan ?? 'FREE'}
                {org.subscription?.status && org.subscription.status !== 'active' && (
                  <Badge tone="warn" className="ml-1">
                    {org.subscription.status}
                  </Badge>
                )}
              </KV>
              <KV k="Status">{org.suspended ? <Badge tone="bad">Suspended</Badge> : org.status}</KV>
              <KV k="Members · leads">
                {org._count.users} · {org._count.leads}
              </KV>
              <KV k="Customer since">{timeAgo(org.createdAt)}</KV>
            </dl>
          </Card>
        )}

        <Card>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
            <Globe size={15} className="text-fg-subtle" /> Request
          </div>
          <dl className="space-y-0.5 text-sm">
            {t.context.impact && (
              <KV k="Impact">{({question: 'A question', problem: 'Something isn’t working', blocking: 'Blocking their work'} as Record<string, string>)[t.context.impact] ?? t.context.impact}</KV>
            )}
            {t.context.page && (
              <KV k="Sent from">
                <span className="font-mono text-xs">{t.context.page}</span>
              </KV>
            )}
            {t.context.userAgent && (
              <KV k="Browser">
                <span className="line-clamp-2 text-xs" title={t.context.userAgent}>
                  {browser(t.context.userAgent)}
                </span>
              </KV>
            )}
            <KV k="Reply target">{dateTime(t.firstResponseDueAt)}</KV>
            <KV k="Customer has read">{t.customerUnread ? 'Not yet' : 'Yes'}</KV>
          </dl>
        </Card>

        {data.otherTickets.length > 0 && (
          <Card>
            <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
              <MessageSquareText size={15} className="text-fg-subtle" /> Other requests from this office
            </div>
            <ul className="space-y-1">
              {data.otherTickets.map((o) => (
                <li key={o.id}>
                  <button className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2" onClick={() => onSelect(o.id)}>
                    <span className="text-xs text-fg-subtle">#{o.number}</span> <span className="text-fg">{o.subject}</span>
                    <span className="block text-xs text-fg-subtle">
                      {STATUS[o.status].label} · {timeAgo(o.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <button className="text-xs text-fg-subtle hover:text-fg" onClick={() => void reload()}>
          Reload ticket
        </button>
      </div>
    </div>
  );
};

/** A ticket setting with its name above it. */
const Control = ({label, action, children}: {label: string; action?: React.ReactNode; children: React.ReactNode}) => (
  <div className="min-w-0">
    <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-fg-subtle">
      <span>{label}</span>
      {action}
    </div>
    {children}
  </div>
);

const Bubble = ({m}: {m: TicketDetail['messages'][number]}) => {
  if (m.authorType === 'system')
    return (
      <div className="flex items-center gap-2 text-[11px] text-fg-subtle">
        <span className="h-px flex-1 bg-line" />
        {m.internal && <Lock size={10} />}
        <span>
          {m.body} · {m.authorName} · {timeAgo(m.createdAt)}
        </span>
        <span className="h-px flex-1 bg-line" />
      </div>
    );
  const staff = m.authorType === 'staff';
  return (
    <div className={cx('flex', staff ? 'justify-end' : 'justify-start')}>
      <div className={cx('max-w-[85%] rounded-xl border px-3.5 py-2.5', m.internal ? 'border-warn/40 bg-warn-soft' : staff ? 'border-brand-500/30 bg-brand-soft' : 'border-line bg-surface-2')}>
        <div className="mb-1 flex items-center gap-2 text-xs">
          <span className="font-semibold text-fg">{m.authorName}</span>
          {m.internal && (
            <Badge tone="warn">
              <Lock size={10} className="mr-0.5 inline" />
              Internal note
            </Badge>
          )}
          <span className="text-fg-subtle" title={dateTime(m.createdAt)}>
            {timeAgo(m.createdAt)}
          </span>
        </div>
        <div className="text-sm break-words whitespace-pre-wrap text-fg-body">{m.body}</div>
      </div>
    </div>
  );
};

/** "Chrome 131 on Windows" from a user agent; the raw string when it is not recognised. */
function browser(ua: string): string {
  const b = /Edg\/(\d+)/.exec(ua)
    ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}`
    : /Chrome\/(\d+)/.exec(ua)
      ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
      : /Firefox\/(\d+)/.exec(ua)
        ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}`
        : /Safari\//.test(ua)
          ? 'Safari'
          : null;
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : null;
  return b ? `${b}${os ? ` on ${os}` : ''}` : ua.slice(0, 80);
}

// ------------------------------------------------------------------ new ticket

export interface NewTicketPreset {
  orgId: string;
  orgName: string;
  requesterId?: string;
  subject?: string;
  message?: string;
  enquiryId?: string;
}

interface OrgHit {
  id: string;
  name: string;
  ownerName: string | null;
  members: number;
}

/** Staff open a ticket for an office: after a call, or from a website enquiry by a customer. */
export const NewTicketDrawer = ({open, preset, onClose, onCreated}: {open: boolean; preset: NewTicketPreset | null; onClose: () => void; onCreated: (id: string) => void}) => {
  const [org, setOrg] = useState<{id: string; name: string} | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<OrgHit[]>([]);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [requesterId, setRequesterId] = useState('');
  const [topic, setTopic] = useState<TicketTopic>('other');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [notify, setNotify] = useState(true);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (!open) return;
    setOrg(preset ? {id: preset.orgId, name: preset.orgName} : null);
    setRequesterId(preset?.requesterId ?? '');
    setSubject(preset?.subject ?? '');
    setMessage(preset?.message ?? '');
    setTopic('other');
    setPriority('normal');
    setNotify(true);
    setQ('');
  }, [open, preset]);

  useEffect(() => {
    if (org || q.trim().length < 2) return setHits([]);
    const timer = setTimeout(() => {
      apiFetch<{organizations: OrgHit[]}>(`/admin/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.organizations))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, org]);

  useEffect(() => {
    setMembers(null);
    if (!org) return;
    supportApi
      .members(org.id)
      .then((list) => {
        setMembers(list);
        setRequesterId((cur) => cur || (list.find((m) => m.admin && m.status === 'active') ?? list[0])?.id || '');
      })
      .catch(() => setMembers([]));
  }, [org]);

  const valid = useMemo(() => !!org && !!requesterId && subject.trim().length >= 3 && message.trim().length > 0, [org, requesterId, subject, message]);

  const save = async () => {
    if (!org || !valid) return;
    setSaving(true);
    try {
      const r = await supportApi.create({orgId: org.id, requesterId, topic, priority, subject: subject.trim(), message: message.trim(), notify, enquiryId: preset?.enquiryId});
      toast(`Ticket #${r.number} opened${notify ? ' and the customer emailed' : ''}.`);
      onCreated(r.id);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not open the ticket.', 'bad');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Open a ticket for an office"
      sub="The customer sees it in Help & support. It starts as awaiting their reply."
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} disabled={!valid} onClick={() => void save()}>
            Open ticket
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="Office">
          {org ? (
            <div className="flex items-center justify-between rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
              <span className="font-medium text-fg">{org.name}</span>
              {!preset && (
                <button className="text-xs text-brand-ink hover:underline" onClick={() => setOrg(null)}>
                  Change
                </button>
              )}
            </div>
          ) : (
            <>
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search offices by name, owner or email" autoFocus />
              {hits.length > 0 && (
                <ul className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-line">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <button className="w-full px-3 py-2 text-left text-sm hover:bg-surface-2" onClick={() => setOrg({id: h.id, name: h.name})}>
                        <span className="font-medium text-fg">{h.name}</span>
                        <span className="block text-xs text-fg-subtle">
                          {h.ownerName ?? 'No owner'} · {h.members} members
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Field>
        {org && (
          <Field label="For">
            {members === null ? (
              <div className="h-9 animate-pulse rounded-lg bg-surface-2" />
            ) : members.length === 0 ? (
              <Notice tone="warn">This office has no members.</Notice>
            ) : (
              <Select label="Requester" value={requesterId} options={members.map((m) => ({value: m.id, label: `${m.name} · ${m.email}${m.admin ? ' · admin' : ''}`}))} onChange={setRequesterId} />
            )}
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Topic">
            <Select label="Topic" value={topic} options={TOPIC_OPTIONS} onChange={setTopic} />
          </Field>
          <Field label="Priority">
            <Select label="Priority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} />
          </Field>
        </div>
        <Field label="Subject">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} placeholder="What it is about" />
        </Field>
        <Field label="First message (the customer sees this)">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={7}
            maxLength={10_000}
            className="w-full resize-y rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-fg outline-none focus:border-brand-500"
          />
        </Field>
        <Toggle checked={notify} onChange={setNotify} label="Email the customer" />
      </div>
    </Drawer>
  );
};

const Field = ({label, children}: {label: string; children: React.ReactNode}) => (
  <div>
    <div className="mb-1 text-xs font-medium text-fg-muted">{label}</div>
    {children}
  </div>
);

export const NoTicket = () => (
  <Card className="flex min-h-[420px] items-center justify-center">
    <Empty icon={<MessageSquareText size={22} />} title="Pick a ticket" body="Its conversation, the customer and their office show here." />
  </Card>
);
