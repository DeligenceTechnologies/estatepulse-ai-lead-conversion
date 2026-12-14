import {CornerDownLeft, Loader2, Search, SearchX, X} from 'lucide-react';
import {Fragment, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {useNavigate} from 'react-router-dom';
import {Avatar, useToast} from '../ui';
import {cx, num, timeAgo} from '@/lib/format';
import {SEARCH_MIN, useSearch, type SearchLead, type SearchOrg, type SearchUser} from '@/lib/search';
import {ALL_NAV, type NavItem} from './nav';

type Hit =
  | {kind: 'page'; key: string; page: NavItem}
  | {kind: 'org'; key: string; org: SearchOrg}
  | {kind: 'user'; key: string; user: SearchUser}
  | {kind: 'lead'; key: string; lead: SearchLead};

const GROUP: Record<Hit['kind'], string> = {page: 'Pages', org: 'Organizations', user: 'People', lead: 'Leads'};

const LEAD_STATUS: Record<string, string> = {
  new: 'New',
  contacting: 'Contacting',
  engaged: 'Engaged',
  follow_up: 'Follow-up',
  interested: 'Interested',
  appointment_requested: 'Appt. requested',
  appointment_booked: 'Appt. booked',
  not_interested: 'Not interested',
  unresponsive: 'Unresponsive',
  closed: 'Closed',
  invalid: 'Invalid',
};

/** Highlights each typed word where it appears in `text`. */
const Mark = ({text, words}: {text: string; words: string[]}) => {
  if (!words.length || !text) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 ? (
          <span key={i} className="font-semibold text-brand-ink">
            {part}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
};

/** Enter on a person or lead copies this; on a page or an organization it opens it. */
const copyTarget = (h: Hit): {value: string; label: string} | null => {
  if (h.kind === 'org') return h.org.ownerEmail ? {value: h.org.ownerEmail, label: 'owner email'} : {value: h.org.id, label: 'ID'};
  if (h.kind === 'user') return {value: h.user.email, label: 'email'};
  if (h.kind === 'lead') return h.lead.email ? {value: h.lead.email, label: 'email'} : {value: h.lead.id, label: 'ID'};
  return null;
};

export const CommandPalette = ({open, onClose}: {open: boolean; onClose: () => void}) => {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const nav = useNavigate();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const {result, loading, error} = useSearch(open ? q : '');

  useEffect(() => {
    if (!open) return;
    setQ('');
    setActive(0);
    const t = setTimeout(() => input.current?.focus(), 10);
    return () => clearTimeout(t);
  }, [open]);

  const term = q.trim().toLowerCase();
  const words = useMemo(() => term.split(/\s+/).filter(Boolean), [term]);
  const searching = term.length >= SEARCH_MIN;

  const hits = useMemo<Hit[]>(() => {
    const pages: Hit[] = ALL_NAV.filter((n) => words.every((w) => `${n.label} ${n.keywords ?? ''}`.toLowerCase().includes(w)))
      .slice(0, term ? 3 : ALL_NAV.length)
      .map((page) => ({kind: 'page', key: `p${page.to}`, page}));
    if (!result) return pages;
    return [
      ...result.organizations.map((org): Hit => ({kind: 'org', key: `o${org.id}`, org})),
      ...result.users.map((user): Hit => ({kind: 'user', key: `u${user.id}`, user})),
      ...result.leads.map((lead): Hit => ({kind: 'lead', key: `l${lead.id}`, lead})),
      ...pages,
    ];
  }, [term, words, result]);

  useEffect(() => setActive(0), [hits]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({block: 'nearest'});
  }, [active]);

  const choose = (h: Hit | undefined) => {
    if (!h) return;
    if (h.kind === 'page') {
      nav(h.page.to);
      onClose();
      return;
    }
    if (h.kind === 'org') {
      nav(`/organizations/${h.org.id}`);
      onClose();
      return;
    }
    const t = copyTarget(h);
    if (!t) return;
    navigator.clipboard
      .writeText(t.value)
      .then(() => toast(`Copied ${t.label}`))
      .catch(() => toast('Could not copy', 'bad'));
  };

  if (!open) return null;

  const current = hits[active];
  const noResults = searching && !loading && !error && !!result && hits.length === 0;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[12vh]">
      <div className="anim-fade absolute inset-0 bg-overlay backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal aria-label="Search" className="anim-pop relative flex max-h-[70vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-[0_24px_80px_-12px_rgb(0_0_0/0.45)]">
        {/* Input */}
        <div className="flex items-center gap-3 px-5">
          {loading ? <Loader2 size={20} className="shrink-0 animate-spin text-brand-ink" /> : <Search size={20} className="shrink-0 text-fg-subtle" />}
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((x) => Math.min(hits.length - 1, x + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((x) => Math.max(0, x - 1)));
              else if (e.key === 'Enter') (e.preventDefault(), choose(current));
              else if (e.key === 'Escape') onClose();
            }}
            maxLength={100}
            placeholder="Search organizations, people, leads…"
            aria-label="Search"
            role="combobox"
            aria-expanded
            aria-controls="palette-results"
            aria-activedescendant={current ? `palette-${current.key}` : undefined}
            className="h-16 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-subtle"
          />
          {q ? (
            <button onClick={() => (setQ(''), input.current?.focus())} aria-label="Clear" className="flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-3 hover:text-fg">
              <X size={16} />
            </button>
          ) : (
            <kbd className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-subtle">Esc</kbd>
          )}
        </div>
        <div className="h-px bg-line" />

        {/* Results */}
        <div ref={list} id="palette-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto p-2">
          {error && <p className="m-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{error}</p>}

          {noResults ? (
            <div className="flex flex-col items-center px-4 py-12 text-center">
              <span className="mb-3 flex size-11 items-center justify-center rounded-xl bg-surface-3 text-fg-subtle">
                <SearchX size={20} />
              </span>
              <p className="text-sm font-medium text-fg">No results</p>
              <p className="mt-1 text-xs text-fg-subtle">Try a name, email or phone digits</p>
            </div>
          ) : !term ? (
            <>
              <p className="px-3 pt-2 pb-2 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">Jump to</p>
              <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
                {hits.map((h, i) =>
                  h.kind === 'page' ? (
                    <button
                      key={h.key}
                      id={`palette-${h.key}`}
                      role="option"
                      aria-selected={i === active}
                      data-i={i}
                      onMouseMove={() => i !== active && setActive(i)}
                      onClick={() => choose(h)}
                      className={cx('flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm transition-colors', i === active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:text-fg')}
                    >
                      <h.page.icon size={16} className={i === active ? 'text-brand-ink' : ''} />
                      <span className="truncate">{h.page.label}</span>
                    </button>
                  ) : null,
                )}
              </div>
            </>
          ) : (
            hits.map((h, i) => (
              <Fragment key={h.key}>
                {(i === 0 || hits[i - 1].kind !== h.kind) && (
                  <p className="px-3 pt-3 pb-1.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase first:pt-1.5">{GROUP[h.kind]}</p>
                )}
                <div
                  id={`palette-${h.key}`}
                  role="option"
                  aria-selected={i === active}
                  data-i={i}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => choose(h)}
                  className={cx('relative flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 transition-colors', i === active && 'bg-surface-3')}
                >
                  {i === active && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-brand-500" />}
                  <Row h={h} words={words} active={i === active} />
                </div>
              </Fragment>
            ))
          )}

          {term && !searching && <p className="px-3 py-3 text-xs text-fg-subtle">Type one more character…</p>}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-4 border-t border-line px-4 py-2.5 text-[11px] text-fg-subtle">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> Navigate
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd> {current && current.kind !== 'page' ? 'Copy' : 'Open'}
          </span>
          {result && (
            <span className="ml-auto tnum">
              {num(result.organizations.length + result.users.length + result.leads.length)} results
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

const Kbd = ({children}: {children: ReactNode}) => (
  <kbd className="inline-flex min-w-5 items-center justify-center rounded border border-line bg-surface-2 px-1 py-px font-sans text-[10px] text-fg-muted">{children}</kbd>
);

const Tag = ({children, tone = 'neutral'}: {children: ReactNode; tone?: 'neutral' | 'good' | 'brand'}) => (
  <span
    className={cx(
      'shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium',
      tone === 'good' && 'bg-good-soft text-good-ink',
      tone === 'brand' && 'bg-brand-soft text-brand-ink',
      tone === 'neutral' && 'bg-surface-3 text-fg-muted',
    )}
  >
    {children}
  </span>
);

const Row = ({h, words, active}: {h: Hit; words: string[]; active: boolean}) => {
  let lead: ReactNode;
  let title: string;
  let sub: string;
  let tag: ReactNode = null;

  if (h.kind === 'page') {
    lead = (
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-fg-muted">
        <h.page.icon size={16} />
      </span>
    );
    title = h.page.label;
    sub = 'Page';
  } else if (h.kind === 'org') {
    const o = h.org;
    lead = <Avatar name={o.name} size={32} square />;
    title = o.name;
    sub = [o.ownerEmail, `${num(o.members)} members`, `${num(o.leads)} leads`].filter(Boolean).join(' · ');
    tag = o.status === 'active' ? <Tag tone="good">Active</Tag> : <Tag>Inactive</Tag>;
  } else if (h.kind === 'user') {
    const u = h.user;
    lead = <Avatar name={u.name || u.email} size={32} />;
    title = u.name || u.email;
    sub = `${u.email} · ${u.organizationName}`;
    tag = <Tag>{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never signed in'}</Tag>;
  } else {
    const l = h.lead;
    lead = <Avatar name={l.name ?? l.email ?? '?'} size={32} />;
    title = l.name ?? l.email ?? 'Unnamed lead';
    sub = [l.organizationName, l.phone, l.source].filter(Boolean).join(' · ');
    tag = <Tag tone="brand">{LEAD_STATUS[l.status] ?? l.status}</Tag>;
  }

  return (
    <>
      {lead}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-fg">
          <Mark text={title} words={words} />
        </div>
        <div className="truncate text-xs text-fg-subtle">
          <Mark text={sub} words={words} />
        </div>
      </div>
      {active && h.kind !== 'page' ? (
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-fg-subtle">
          <CornerDownLeft size={12} /> {h.kind === 'org' ? 'Open' : `Copy ${copyTarget(h)?.label}`}
        </span>
      ) : (
        tag
      )}
    </>
  );
};
