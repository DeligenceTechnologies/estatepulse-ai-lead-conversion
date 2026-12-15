import {Bold, Heading2, Italic, Link2, List, ListOrdered, Mail, Search, Sparkles, X} from 'lucide-react';
import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Badge, Button, Card, CardHeader, Drawer, Empty, Input, KV, Modal, PageHeader, Segmented, StatusPill, Tabs, useToast} from '@/components/ui';
import {ApiError, type AdminMe} from '@/lib/api';
import {
  clearDraft,
  EMAIL_RE,
  emailApi,
  EMPTY_DRAFT,
  loadDraft,
  parseAddresses,
  saveDraft,
  type EmailContent,
  type EmailDraft,
  type EmailTone,
  type MailStatus,
  type SentEmail,
  type SentPage,
} from '@/lib/email';
import {cx, dateTime, num, timeAgo} from '@/lib/format';
import {pick} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {SEARCH_MIN, useSearch} from '@/lib/search';
import {Notice} from './NangoForms';

const TABS = ['compose', 'sent'] as const;
const FIELD = 'w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-subtle focus:border-brand-500';
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * Send Email: write an email by hand and send it to any address through AWS SES, from MAIL_FROM.
 * Branded (RealtyVA layout) or plain, with a live preview of exactly what goes out. Every send is
 * kept in the Sent list (and the audit log). The draft is kept in this browser until sent.
 */
export const Email = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'compose');
  const status = useApiGet<MailStatus>('/admin/email/status', 'Could not read the SES status.');
  const me = useApiGet<AdminMe>('/admin/me', 'Could not load your account.');
  const [draft, setDraft] = useState<EmailDraft>(loadDraft);
  const [sentKey, setSentKey] = useState(0);
  const go = (t: (typeof TABS)[number]) =>
    setParams(
      (p) => {
        if (t === 'compose') p.delete('tab');
        else p.set('tab', t);
        return p;
      },
      {replace: true},
    );

  useEffect(() => saveDraft(draft), [draft]);

  return (
    <>
      <PageHeader title="Send Email" sub={status.data?.from ? `Through AWS SES · from ${status.data.from}` : 'Through AWS SES'} />
      <SesStatus s={status.data} error={status.error?.message} />
      <Tabs
        value={tab}
        onChange={go}
        tabs={[
          {value: 'compose', label: 'Compose'},
          {value: 'sent', label: 'Sent'},
        ]}
      />
      <div className="mt-4">
        {tab === 'compose' && (
          <Compose
            draft={draft}
            setDraft={setDraft}
            status={status.data}
            myEmail={me.data?.email ?? null}
            onSent={() => {
              setSentKey((k) => k + 1);
              void status.reload();
            }}
          />
        )}
        {tab === 'sent' && (
          <Sent
            key={sentKey}
            onUse={(e) => {
              setDraft({to: e.to, cc: e.cc, bcc: e.bcc, replyTo: e.replyTo ?? '', separate: e.separate, subject: e.subject, heading: e.heading, body: e.body, button: e.button, style: e.style});
              go('compose');
            }}
          />
        )}
      </div>
    </>
  );
};

// ------------------------------------------------------------------ SES status

const SesStatus = ({s, error}: {s: MailStatus | null; error?: string}) => {
  if (error) return <Banner tone="warn">{error}</Banner>;
  if (!s) return null;
  if (!s.provider) return <Banner tone="bad">Email is not set up on this server. Set MAIL_PROVIDER=ses in the backend .env.</Banner>;
  if (s.error) return <Banner tone="warn">Could not reach SES to check the account: {s.error}</Banner>;
  if (s.sendingEnabled === false) return <Banner tone="bad">SES has paused sending for this account. Nothing will be delivered until AWS lifts it.</Banner>;
  const quota = s.max24HourSend !== null && s.sentLast24Hours !== null ? `${num(Math.round(s.sentLast24Hours))} of ${num(Math.round(s.max24HourSend))} sent in 24 hours` : null;
  if (s.productionAccess === false) return <Banner tone="warn">SES sandbox: only addresses verified in AWS receive email.{quota ? ` ${quota}.` : ''}</Banner>;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
      <span className="flex items-center gap-1.5 font-medium text-good-ink">
        <span className="size-2 rounded-full bg-good" />
        Ready to send
      </span>
      {quota && <span>{quota}</span>}
      {s.maxSendRate !== null && <span>{num(s.maxSendRate)} per second</span>}
    </div>
  );
};

const Banner = ({tone, children}: {tone: 'bad' | 'warn'; children: ReactNode}) => (
  <div className="mb-4">
    <Notice tone={tone}>{children}</Notice>
  </div>
);

// ------------------------------------------------------------------ compose

const Compose = ({
  draft,
  setDraft,
  status,
  myEmail,
  onSent,
}: {
  draft: EmailDraft;
  setDraft: React.Dispatch<React.SetStateAction<EmailDraft>>;
  status: MailStatus | null;
  myEmail: string | null;
  onSent: () => void;
}) => {
  const toast = useToast();
  const [showCc, setShowCc] = useState(draft.cc.length > 0 || draft.bcc.length > 0);
  const [showReply, setShowReply] = useState(!!draft.replyTo);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<'send' | 'test' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof EmailDraft>(k: K, v: EmailDraft[K]) => setDraft((d) => ({...d, [k]: v}));

  const many = draft.to.length > 1;
  const separate = draft.separate && many;
  const cc = separate ? [] : draft.cc;
  const bcc = separate ? [] : draft.bcc;
  const all = [...draft.to, ...cc, ...bcc];
  const invalid = all.filter((a) => !EMAIL_RE.test(a));
  const replyBad = !!draft.replyTo.trim() && !EMAIL_RE.test(draft.replyTo.trim());
  const buttonBad = !!draft.button && (!!draft.button.label.trim() || !!draft.button.url.trim()) && (!draft.button.label.trim() || !/^https:\/\/\S+\.\S+/.test(draft.button.url.trim()));
  const max = status?.maxRecipients ?? 50;
  const problems = [
    !draft.to.length && 'Add at least one recipient',
    invalid.length > 0 && `Fix ${invalid.length === 1 ? 'the address' : `${invalid.length} addresses`} in red`,
    all.length > max && `At most ${max} recipients`,
    !draft.subject.trim() && 'Add a subject',
    !draft.body.trim() && 'Write a message',
    replyBad && 'Fix the reply-to address',
    buttonBad && 'The button needs text and an https:// link',
  ].filter(Boolean) as string[];
  const contentOk = !!draft.subject.trim() && !!draft.body.trim() && !buttonBad;
  const canSend = !problems.length && status?.provider !== null && status?.sendingEnabled !== false;

  /** Wraps the selection in the message box with `before`/`after`, or inserts `line` at the start of each selected line. */
  const format = (before: string, after = before, line?: string) => {
    const el = body.current;
    if (!el) return;
    const {selectionStart: a, selectionEnd: b, value} = el;
    let next: string;
    let caret: [number, number];
    if (line !== undefined) {
      const start = value.lastIndexOf('\n', a - 1) + 1;
      const block = value.slice(start, b) || '';
      const lines = (block || 'Item').split('\n').map((l, i) => (line === '1. ' ? `${i + 1}. ` : line) + l);
      next = value.slice(0, start) + lines.join('\n') + value.slice(b);
      caret = [start, start + lines.join('\n').length];
    } else {
      const sel = value.slice(a, b) || (before === '[' ? 'link text' : 'text');
      next = value.slice(0, a) + before + sel + after + value.slice(b);
      caret = [a + before.length, a + before.length + sel.length];
    }
    set('body', next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(...caret);
    });
  };

  const send = async (test: boolean) => {
    setBusy(test ? 'test' : 'send');
    setError(null);
    try {
      const r = await emailApi.send(test ? {...draft, to: [myEmail!], cc: [], bcc: [], separate: false, subject: `[Test] ${draft.subject}`} : draft);
      onSent();
      if (test) {
        toast(`Test sent to ${myEmail}`);
      } else {
        setConfirm(false);
        if (r.failed.length) {
          setError(`Sent to ${r.sent}. Not sent to ${r.failed.length}: ${r.failed.map((f) => f.to).join(', ')} (${r.failed[0].error})`);
          setDraft((d) => ({...d, to: r.failed.map((f) => f.to)}));
        } else {
          toast(`Email sent to ${num(r.sent)} ${r.sent === 1 ? 'person' : 'people'}`);
          clearDraft();
          setDraft(EMPTY_DRAFT);
          setShowCc(false);
          setShowReply(false);
        }
      }
    } catch (e) {
      setConfirm(false);
      setError(errorText(e, 'Could not send the email. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <div className="space-y-4">
          <Row label="To">
            <Recipients value={draft.to} onChange={(v) => set('to', v)} autoFocus placeholder="Type an email or search people" />
          </Row>
          <div className="-mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 pl-0 text-[13px] sm:pl-20">
            {!separate && !showCc && (
              <button className="text-brand-600 hover:underline" onClick={() => setShowCc(true)}>
                Add Cc / Bcc
              </button>
            )}
            {!showReply && (
              <button className="text-brand-600 hover:underline" onClick={() => setShowReply(true)}>
                Add Reply-to
              </button>
            )}
            {many && (
              <label className="flex cursor-pointer items-center gap-2 text-fg-body">
                <input type="checkbox" checked={draft.separate} onChange={(e) => set('separate', e.target.checked)} className="accent-[var(--brand-600)]" />
                Send each person their own copy
              </label>
            )}
          </div>
          {showCc && !separate && (
            <>
              <Row label="Cc">
                <Recipients value={draft.cc} onChange={(v) => set('cc', v)} />
              </Row>
              <Row label="Bcc">
                <Recipients value={draft.bcc} onChange={(v) => set('bcc', v)} />
              </Row>
            </>
          )}
          {showReply && (
            <Row label="Reply-to">
              <Input type="email" placeholder="Where replies go" value={draft.replyTo} onChange={(e) => set('replyTo', e.target.value)} className={cx(replyBad && '!border-bad')} />
            </Row>
          )}
          <Writer draft={draft} setDraft={setDraft} />
          <Row label="Subject">
            <Input value={draft.subject} onChange={(e) => set('subject', e.target.value)} maxLength={200} placeholder="What the email is about" />
          </Row>
          <Row label="Design">
            <Segmented
              value={draft.style}
              onChange={(v) => set('style', v)}
              options={[
                {value: 'branded', label: 'RealtyVA Branded'},
                {value: 'plain', label: 'Plain'},
              ]}
            />
          </Row>
          {draft.style === 'branded' && (
            <Row label="Heading">
              <Input value={draft.heading} onChange={(e) => set('heading', e.target.value)} maxLength={150} placeholder="Optional, e.g. Hi Rohit," />
            </Row>
          )}

          <div>
            <div className="flex items-center justify-between rounded-t-lg border border-b-0 border-line bg-surface-2 px-1.5 py-1">
              <div className="flex items-center">
                <Tool label="Bold" onClick={() => format('**')}>
                  <Bold size={15} />
                </Tool>
                <Tool label="Italic" onClick={() => format('*')}>
                  <Italic size={15} />
                </Tool>
                <Tool label="Link" onClick={() => format('[', '](https://)')}>
                  <Link2 size={15} />
                </Tool>
                <Tool label="Bulleted list" onClick={() => format('', '', '- ')}>
                  <List size={15} />
                </Tool>
                <Tool label="Numbered list" onClick={() => format('', '', '1. ')}>
                  <ListOrdered size={15} />
                </Tool>
                <Tool label="Sub-heading" onClick={() => format('', '', '## ')}>
                  <Heading2 size={15} />
                </Tool>
              </div>
              <span className="pr-1.5 text-[11px] text-fg-subtle tnum">{num(draft.body.length)} / 20,000</span>
            </div>
            <textarea
              ref={body}
              value={draft.body}
              onChange={(e) => set('body', e.target.value)}
              maxLength={20_000}
              placeholder={'Write your message.\n\nLeave a blank line between paragraphs.'}
              className={cx(FIELD, 'min-h-[260px] resize-y rounded-t-none leading-relaxed')}
            />
          </div>

          {draft.button ? (
            <div className="rounded-lg border border-line p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[13px] font-medium text-fg-body">Button</span>
                <button className="text-[13px] text-fg-subtle hover:text-bad-ink" onClick={() => set('button', null)}>
                  Remove
                </button>
              </div>
              <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
                <Input placeholder="Button text" value={draft.button.label} maxLength={40} onChange={(e) => set('button', {...draft.button!, label: e.target.value})} />
                <Input placeholder="https://" value={draft.button.url} onChange={(e) => set('button', {...draft.button!, url: e.target.value})} className={cx(buttonBad && '!border-bad')} />
              </div>
            </div>
          ) : (
            <button className="text-[13px] text-brand-600 hover:underline" onClick={() => set('button', {label: '', url: ''})}>
              Add a Button
            </button>
          )}

          {error && <Notice tone="bad">{error}</Notice>}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <span className="text-xs text-fg-subtle">{problems[0] ?? `${num(all.length)} recipient${all.length === 1 ? '' : 's'} · draft saved`}</span>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  clearDraft();
                  setDraft(EMPTY_DRAFT);
                  setError(null);
                  setShowCc(false);
                  setShowReply(false);
                }}
              >
                Clear
              </Button>
              <Button disabled={!myEmail || !contentOk || busy !== null} loading={busy === 'test'} onClick={() => void send(true)}>
                Send Test to Me
              </Button>
              <Button variant="primary" disabled={!canSend || busy !== null} onClick={() => setConfirm(true)}>
                Send Email
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <Preview draft={draft} from={status?.from ?? null} recipients={separate ? draft.to.slice(0, 1) : draft.to} />

      <Modal
        open={confirm}
        onClose={() => busy === null && setConfirm(false)}
        title="Send this email?"
        footer={
          <>
            <Button variant="ghost" disabled={busy !== null} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy === 'send'} onClick={() => void send(false)}>
              Send Now
            </Button>
          </>
        }
      >
        <dl>
          <KV k="Subject">
            <span className="line-clamp-2 max-w-72">{draft.subject}</span>
          </KV>
          <KV k="To">{list(draft.to)}</KV>
          {cc.length > 0 && <KV k="Cc">{list(cc)}</KV>}
          {bcc.length > 0 && <KV k="Bcc">{list(bcc)}</KV>}
          {draft.replyTo.trim() && <KV k="Reply-to">{draft.replyTo.trim()}</KV>}
          {many && <KV k="Delivery">{separate ? 'Each gets their own copy' : 'One email, everyone sees all To addresses'}</KV>}
        </dl>
        <p className="mt-3 text-xs text-fg-subtle">It goes out at once and cannot be called back.</p>
      </Modal>
    </div>
  );
};

// ------------------------------------------------------------------ virtual assistant

/** Tell the Virtual Assistant what to say; it writes the subject, heading and message. Staff review and send it themselves. */
const Writer = ({draft, setDraft}: {draft: EmailDraft; setDraft: React.Dispatch<React.SetStateAction<EmailDraft>>}) => {
  const toast = useToast();
  const [open, setOpen] = useState(!draft.body.trim());
  const [instructions, setInstructions] = useState('');
  const [tone, setTone] = useState<EmailTone>('professional');
  const [busy, setBusy] = useState<'write' | 'improve' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<Pick<EmailDraft, 'subject' | 'heading' | 'body'> | null>(null);
  const hasDraft = !!draft.body.trim();

  const run = async (mode: 'write' | 'improve') => {
    setBusy(mode);
    setError(null);
    try {
      const r = await emailApi.write({
        instructions: instructions.trim(),
        tone,
        to: draft.to.filter((a) => EMAIL_RE.test(a)),
        ...(mode === 'improve' ? {subject: draft.subject, body: draft.body} : {}),
      });
      setUndo({subject: draft.subject, heading: draft.heading, body: draft.body});
      setDraft((d) => ({...d, subject: r.subject, heading: d.style === 'branded' ? r.heading : d.heading, body: r.body}));
      toast(mode === 'improve' ? 'Draft improved. Read it before sending.' : 'Email written. Read it before sending.');
    } catch (e) {
      setError(errorText(e, 'The Virtual Assistant could not write it. Try again.'));
    } finally {
      setBusy(null);
    }
  };

  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 rounded-lg border border-dashed border-brand-500/50 bg-brand-500/5 px-3 py-2.5 text-left text-[13px] font-medium text-brand-600 hover:bg-brand-500/10"
      >
        <Sparkles size={15} />
        Write with Virtual Assistant
      </button>
    );

  return (
    <div className="rounded-xl border border-brand-500/40 bg-linear-to-br from-brand-500/10 via-surface to-surface p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold text-fg">
          <span className="flex size-7 items-center justify-center rounded-lg bg-brand-500/15 text-brand-600">
            <Sparkles size={15} />
          </span>
          Write with Virtual Assistant
        </span>
        <button type="button" className="text-[13px] text-fg-subtle hover:text-fg" onClick={() => setOpen(false)}>
          Hide
        </button>
      </div>
      <textarea
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        maxLength={3000}
        placeholder={'What should the email say? Any language is fine.\ne.g. Welcome Rohit to RealtyVA, ask him to connect his CRM and book a 15 min onboarding call this week.'}
        className={cx(FIELD, 'min-h-[92px] resize-y bg-surface')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && instructions.trim() && !busy) void run('write');
        }}
      />
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={tone}
          onChange={setTone}
          options={[
            {value: 'professional', label: 'Professional'},
            {value: 'friendly', label: 'Friendly'},
            {value: 'short', label: 'Short'},
          ]}
        />
        <div className="flex gap-2">
          {hasDraft && (
            <Button disabled={busy !== null} loading={busy === 'improve'} onClick={() => void run('improve')}>
              Improve My Draft
            </Button>
          )}
          <Button variant="primary" disabled={!instructions.trim() || busy !== null} loading={busy === 'write'} onClick={() => void run('write')}>
            {hasDraft ? 'Write New' : 'Write Email'}
          </Button>
        </div>
      </div>
      {error && (
        <div className="mt-3">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}
      {undo && !busy && (
        <p className="mt-3 text-[13px] text-fg-muted">
          Filled in the subject{draft.style === 'branded' ? ', heading' : ''} and message.{' '}
          <button
            type="button"
            className="font-medium text-brand-600 hover:underline"
            onClick={() => {
              setDraft((d) => ({...d, ...undo}));
              setUndo(null);
            }}
          >
            Undo
          </button>
        </p>
      )}
    </div>
  );
};

const list = (xs: string[]) => (xs.length <= 2 ? xs.join(', ') : `${xs.slice(0, 2).join(', ')} +${xs.length - 2} more`);

const Row = ({label, children}: {label: string; children: ReactNode}) => (
  <div className="grid gap-1.5 sm:grid-cols-[68px_1fr] sm:items-start sm:gap-3">
    <span className="pt-2 text-[13px] font-medium text-fg-muted">{label}</span>
    <div className="min-w-0">{children}</div>
  </div>
);

const Tool = ({label, onClick, children}: {label: string; onClick: () => void; children: ReactNode}) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} className="rounded-md p-1.5 text-fg-muted hover:bg-surface-3 hover:text-fg">
    {children}
  </button>
);

// ------------------------------------------------------------------ recipients

/** Addresses as chips: type or paste (comma, space or Enter separates), or pick a person from search. */
const Recipients = ({value, onChange, autoFocus, placeholder = 'Add an email'}: {value: string[]; onChange: (v: string[]) => void; autoFocus?: boolean; placeholder?: string}) => {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const {result} = useSearch(open ? text : '');
  const suggestions = useMemo(() => (result?.users ?? []).filter((u) => !value.includes(u.email.toLowerCase())).slice(0, 6), [result, value]);

  const add = (raw: string) => {
    const next = parseAddresses(raw).filter((a) => !value.includes(a));
    if (next.length) onChange([...value, ...next]);
    setText('');
    setActive(0);
  };

  return (
    <div className="relative">
      <div
        className="flex min-h-9 cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-2 py-1.5 transition-colors focus-within:border-brand-500"
        onClick={() => input.current?.focus()}
      >
        {value.map((a) => (
          <span
            key={a}
            className={cx('flex max-w-full items-center gap-1 rounded-md py-0.5 pr-1 pl-2 text-[13px]', EMAIL_RE.test(a) ? 'bg-surface-3 text-fg' : 'bg-bad-soft text-bad-ink')}
            title={EMAIL_RE.test(a) ? a : 'Not a valid email'}
          >
            <span className="truncate">{a}</span>
            <button
              type="button"
              aria-label={`Remove ${a}`}
              className="rounded p-0.5 hover:bg-surface-2"
              onClick={(e) => {
                e.stopPropagation();
                onChange(value.filter((x) => x !== a));
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          value={text}
          autoFocus={autoFocus}
          placeholder={value.length ? '' : placeholder}
          className="h-6 min-w-40 flex-1 bg-transparent px-1 text-sm text-fg outline-none placeholder:text-fg-subtle"
          onChange={(e) => {
            const v = e.target.value;
            if (/[,;\s]$/.test(v) && v.trim()) add(v);
            else {
              setText(v);
              setOpen(true);
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text');
            if (/[,;\s]/.test(pasted.trim())) {
              e.preventDefault();
              add(text + pasted);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && suggestions.length) {
              e.preventDefault();
              setActive((i) => (i + 1) % suggestions.length);
            } else if (e.key === 'ArrowUp' && suggestions.length) {
              e.preventDefault();
              setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
            } else if (e.key === 'Enter' || e.key === 'Tab') {
              if (open && suggestions[active] && !EMAIL_RE.test(text.trim())) {
                e.preventDefault();
                add(suggestions[active].email);
              } else if (text.trim()) {
                e.preventDefault();
                add(text);
              }
            } else if (e.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1));
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          onBlur={() => {
            setTimeout(() => setOpen(false), 150);
            if (text.trim()) add(text);
          }}
        />
      </div>
      {open && text.trim().length >= SEARCH_MIN && suggestions.length > 0 && (
        <ul className="absolute top-full right-0 left-0 z-20 mt-1 overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-2xl">
          {suggestions.map((u, i) => (
            <li key={u.id}>
              <button
                type="button"
                className={cx('flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm', i === active ? 'bg-surface-2' : 'hover:bg-surface-2')}
                onMouseDown={(e) => {
                  e.preventDefault();
                  add(u.email);
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-fg">{u.name}</span>
                  <span className="block truncate text-xs text-fg-subtle">{u.email}</span>
                </span>
                <span className="shrink-0 truncate text-xs text-fg-muted">{u.organizationName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ preview

/** The server's own render of the email (debounced), shown in a sandboxed frame. */
function usePreview(c: EmailContent | null) {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = c ? JSON.stringify(c) : '';
  useEffect(() => {
    if (!c) return;
    let stale = false;
    const t = setTimeout(() => {
      emailApi
        .preview(c)
        .then((r) => !stale && (setHtml(r.html), setError(null)))
        .catch((e: unknown) => !stale && setError(errorText(e, 'Preview failed.')));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return {html, error};
}

const previewContent = (d: EmailContent): EmailContent => ({
  subject: d.subject || 'Subject',
  heading: d.heading,
  body: d.body || 'Your message shows here.',
  // A half-written button would fail validation: preview it only once it has text and a link.
  button: d.button?.label.trim() && /^https:\/\/\S+\.\S+/.test(d.button.url.trim()) ? d.button : null,
  style: d.style,
});

const Frame = ({html, error, height = 560}: {html: string | null; error: string | null; height?: number}) => {
  const [width, setWidth] = useState<'desktop' | 'mobile'>('desktop');
  return (
    <div>
      <div className="mb-2 flex justify-end">
        <Segmented
          value={width}
          onChange={setWidth}
          options={[
            {value: 'desktop', label: 'Desktop'},
            {value: 'mobile', label: 'Mobile'},
          ]}
        />
      </div>
      {error && !html ? (
        <Notice tone="warn">{error}</Notice>
      ) : (
        <div className="flex justify-center overflow-hidden rounded-lg border border-line bg-[#f1f5f9]">
          {html ? (
            <iframe title="Email preview" sandbox="" srcDoc={html} className="block bg-white transition-all" style={{width: width === 'mobile' ? 375 : '100%', height}} />
          ) : (
            <div className="animate-pulse" style={{height}} />
          )}
        </div>
      )}
    </div>
  );
};

const Preview = ({draft, from, recipients}: {draft: EmailDraft; from: string | null; recipients: string[]}) => {
  const {html, error} = usePreview(previewContent(draft));
  return (
    <div className="xl:sticky xl:top-4 xl:self-start">
      <Card>
        <CardHeader title="Preview" sub="Exactly what they will receive" />
        <dl className="mb-3 rounded-lg border border-line px-3 text-[13px]">
          <KV k="From">{from ?? '—'}</KV>
          <KV k="To">{recipients.length ? list(recipients) : '—'}</KV>
          <KV k="Subject">
            <span className="line-clamp-1 max-w-80 font-medium">{draft.subject || '—'}</span>
          </KV>
        </dl>
        <Frame html={html} error={error} />
      </Card>
    </div>
  );
};

// ------------------------------------------------------------------ sent

const Sent = ({onUse}: {onUse: (e: SentEmail) => void}) => {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<SentEmail | null>(null);
  useEffect(() => {
    const t = setTimeout(() => (setTerm(q.trim()), setPage(1)), 300);
    return () => clearTimeout(t);
  }, [q]);
  const {data, error, loading} = useApiGet<SentPage>(`/admin/email/sent?page=${page}${term ? `&q=${encodeURIComponent(term)}` : ''}`, 'Could not load sent emails.');
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Card pad={false}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Sent Emails</h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">{data ? `${num(data.total)} sent from the console` : 'From the console'}</p>
        </div>
        <Input icon={<Search size={15} />} placeholder="Search subject or exact email" value={q} onChange={(e) => setQ(e.target.value)} className="w-72" />
      </div>
      {error && !data ? (
        <div className="px-5 pb-5">
          <Notice tone="bad">{error.message}</Notice>
        </div>
      ) : !data && loading ? (
        <div className="h-48 animate-pulse border-t border-line" />
      ) : !data?.items.length ? (
        <Empty icon={<Mail size={20} />} title={term ? 'No Matches' : 'Nothing Sent Yet'} body={term ? 'Nothing matches that search.' : 'Emails you send show up here.'} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-y border-line text-left text-xs text-fg-subtle">
                <tr>
                  <th className="py-2.5 pl-5 font-medium">Subject</th>
                  <th className="px-3 font-medium">To</th>
                  <th className="px-3 font-medium">Sent By</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-3 pr-5 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.items.map((e) => (
                  <tr key={e.id} className="cursor-pointer hover:bg-surface-2/60" onClick={() => setOpen(e)}>
                    <td className="max-w-80 py-3 pl-5">
                      <span className="block truncate font-medium text-fg">{e.subject}</span>
                      <span className="block truncate text-xs text-fg-subtle">{e.body.replace(/\s+/g, ' ').slice(0, 120)}</span>
                    </td>
                    <td className="max-w-56 px-3 text-fg-body">
                      <span className="block truncate">{list([...e.to, ...e.cc, ...e.bcc])}</span>
                    </td>
                    <td className="px-3 whitespace-nowrap text-fg-muted">{e.by ?? '—'}</td>
                    <td className="px-3">
                      <SendState e={e} />
                    </td>
                    <td className="px-3 pr-5 text-right whitespace-nowrap text-fg-muted" title={dateTime(e.sentAt)}>
                      {timeAgo(e.sentAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-line px-5 py-3 text-[13px] text-fg-muted">
              <span>
                Page {page} of {pages}
              </span>
              <div className="flex gap-2">
                <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <SentDrawer e={open} onClose={() => setOpen(null)} onUse={(e) => (setOpen(null), onUse(e))} />
    </Card>
  );
};

const SendState = ({e}: {e: SentEmail}) =>
  !e.failed.length ? <StatusPill tone="good">Sent</StatusPill> : e.sent ? <StatusPill tone="warn">Partly Sent</StatusPill> : <StatusPill tone="bad">Failed</StatusPill>;

const SentDrawer = ({e, onClose, onUse}: {e: SentEmail | null; onClose: () => void; onUse: (e: SentEmail) => void}) => {
  const {html, error} = usePreview(e);
  if (!e) return null;
  return (
    <Drawer
      open
      onClose={onClose}
      title={e.subject}
      sub={`${dateTime(e.sentAt)}${e.by ? ` · by ${e.by}` : ''}`}
      width={680}
      footer={
        <Button variant="primary" onClick={() => onUse(e)}>
          Use Again
        </Button>
      }
    >
      <div className="space-y-4">
        <dl className="rounded-lg border border-line px-3">
          <KV k="Status">
            <SendState e={e} />
          </KV>
          <KV k="To">
            <Addresses xs={e.to} />
          </KV>
          {e.cc.length > 0 && (
            <KV k="Cc">
              <Addresses xs={e.cc} />
            </KV>
          )}
          {e.bcc.length > 0 && (
            <KV k="Bcc">
              <Addresses xs={e.bcc} />
            </KV>
          )}
          {e.replyTo && <KV k="Reply-to">{e.replyTo}</KV>}
          {e.to.length > 1 && <KV k="Delivery">{e.separate ? 'Own copy each' : 'One email to all'}</KV>}
          <KV k="Design">{e.style === 'branded' ? 'RealtyVA Branded' : 'Plain'}</KV>
        </dl>
        {e.failed.length > 0 && (
          <Notice tone="bad">
            <span>
              Not delivered to {e.failed.map((f) => f.to).join(', ')}.<span className="block opacity-90">{e.failed[0].error}</span>
            </span>
          </Notice>
        )}
        <Frame html={html} error={error} height={520} />
      </div>
    </Drawer>
  );
};

const Addresses = ({xs}: {xs: string[]}) => (
  <span className="flex max-w-96 flex-wrap justify-end gap-1">
    {xs.map((a) => (
      <Badge key={a}>{a}</Badge>
    ))}
  </span>
);
