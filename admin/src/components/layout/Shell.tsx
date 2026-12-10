import {Bell, Building2, ChevronsLeft, CornerDownLeft, LogOut, Menu as MenuIcon, Moon, Search, Sun, User as UserIcon, UserSquare2, X} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {NavLink, Outlet, useLocation, useNavigate} from 'react-router-dom';
import {leads, notifications, organizations, users} from '@/data/seed';
import {useApp} from '@/lib/app';
import {ago, cx} from '@/lib/format';
import {Avatar, Badge, IconButton, Menu, Popover} from '../ui';
import {ALL_NAV, NAV} from './nav';

const Logo = ({collapsed}: {collapsed?: boolean}) => (
  <div className="flex items-center gap-2.5">
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white shadow-[0_4px_14px_-4px_var(--brand-500)]">
      <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden>
        <path d="M3 11.5 12 3l9 8.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
      </svg>
    </span>
    {!collapsed && (
      <div className="leading-tight">
        <div className="text-[15px] font-bold text-fg">RealtyVA</div>
        <div className="text-[11px] font-medium tracking-wider text-fg-subtle uppercase">Admin console</div>
      </div>
    )}
  </div>
);

const Sidebar = ({collapsed, onNavigate}: {collapsed: boolean; onNavigate?: () => void}) => (
  <nav aria-label="Main" className="flex h-full flex-col">
    <div className={cx('flex h-16 items-center border-b border-line', collapsed ? 'justify-center' : 'px-5')}>
      <Logo collapsed={collapsed} />
    </div>
    <div className="flex-1 overflow-y-auto px-3 py-4">
      {NAV.map((sec) => (
        <div key={sec.section} className="mb-5">
          {!collapsed && <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">{sec.section}</div>}
          <ul className="space-y-0.5">
            {sec.items.map((it) => (
              <li key={it.to}>
                <NavLink
                  to={it.to}
                  end={it.to === '/'}
                  onClick={onNavigate}
                  title={collapsed ? it.label : undefined}
                  className={({isActive}) =>
                    cx(
                      'group relative flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
                      collapsed && 'justify-center',
                      isActive ? 'bg-brand-soft text-brand-ink' : 'text-fg-muted hover:bg-surface-3 hover:text-fg',
                    )
                  }
                >
                  {({isActive}) => (
                    <>
                      {isActive && <span className="absolute top-1.5 bottom-1.5 left-0 w-[3px] rounded-r bg-brand-500" />}
                      <it.icon size={18} strokeWidth={isActive ? 2.3 : 2} />
                      {!collapsed && <span className="flex-1">{it.label}</span>}
                      {!collapsed && it.badge ? <span className="rounded-full bg-bad px-1.5 text-[11px] font-semibold text-white tnum">{it.badge}</span> : null}
                      {collapsed && it.badge ? <span className="absolute top-1 right-1 size-2 rounded-full bg-bad" /> : null}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
    {!collapsed && (
      <div className="m-3 rounded-xl border border-line bg-surface-2 p-3.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-fg">
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" />
            <span className="relative inline-flex size-2 rounded-full bg-good" />
          </span>
          Production · us-east-1
        </div>
        <p className="mt-1 text-xs text-fg-subtle">v2.18.4 · deployed 2h ago</p>
      </div>
    )}
  </nav>
);

/* ------------------------------------------------------- Command palette */

type Hit = {id: string; label: string; sub: string; to: string; icon: React.ReactNode; group: string};

const CommandPalette = ({open, onClose}: {open: boolean; onClose: () => void}) => {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setI(0);
      setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);

  const hits = useMemo<Hit[]>(() => {
    const t = q.trim().toLowerCase();
    const pages = ALL_NAV.filter((n) => !t || `${n.label} ${n.keywords}`.toLowerCase().includes(t)).map((n) => ({id: n.to, label: n.label, sub: 'Page', to: n.to, icon: <n.icon size={16} />, group: 'Pages'}));
    if (!t) return pages;
    const orgs = organizations
      .filter((o) => `${o.name} ${o.owner} ${o.domain}`.toLowerCase().includes(t))
      .slice(0, 5)
      .map((o) => ({id: o.id, label: o.name, sub: `${o.owner} · ${o.market}`, to: `/organizations/${o.id}`, icon: <Building2 size={16} />, group: 'Organizations'}));
    const us = users
      .filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(t))
      .slice(0, 5)
      .map((u) => ({id: u.id, label: u.name, sub: `${u.email} · ${u.orgName}`, to: `/users?q=${encodeURIComponent(u.email)}`, icon: <UserIcon size={16} />, group: 'Users'}));
    const ls = leads
      .filter((l) => `${l.name} ${l.phone} ${l.email}`.toLowerCase().includes(t))
      .slice(0, 4)
      .map((l) => ({id: l.id, label: l.name, sub: `${l.orgName} · ${l.source}`, to: `/leads?q=${encodeURIComponent(l.name)}`, icon: <UserSquare2 size={16} />, group: 'Leads'}));
    return [...pages, ...orgs, ...us, ...ls];
  }, [q]);

  const go = (h: Hit | undefined) => {
    if (!h) return;
    nav(h.to);
    onClose();
  };

  if (!open) return null;
  let last = '';
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-[14vh]">
      <div className="anim-fade absolute inset-0 bg-overlay backdrop-blur-[2px]" onClick={onClose} />
      <div role="dialog" aria-modal aria-label="Search" className="anim-pop relative w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={18} className="text-fg-subtle" />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setI(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setI((x) => Math.min(hits.length - 1, x + 1)));
              if (e.key === 'ArrowUp') (e.preventDefault(), setI((x) => Math.max(0, x - 1)));
              if (e.key === 'Enter') go(hits[i]);
              if (e.key === 'Escape') onClose();
            }}
            placeholder="Search organizations, users, leads, pages…"
            className="h-13 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-subtle"
          />
          <kbd className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg-subtle">Esc</kbd>
        </div>
        <ul className="max-h-[52vh] overflow-y-auto p-2">
          {hits.length === 0 && <li className="px-3 py-8 text-center text-sm text-fg-subtle">No results for “{q}”</li>}
          {hits.map((h, k) => {
            const head = h.group !== last ? ((last = h.group), <li key={`g-${h.group}`} className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase">{h.group}</li>) : null;
            return [
              head,
              <li key={h.group + h.id}>
                <button
                  onMouseEnter={() => setI(k)}
                  onClick={() => go(h)}
                  className={cx('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left', k === i ? 'bg-brand-soft' : 'hover:bg-surface-2')}
                >
                  <span className={cx('flex size-8 items-center justify-center rounded-lg', k === i ? 'bg-brand-600 text-white' : 'bg-surface-3 text-fg-muted')}>{h.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-fg">{h.label}</span>
                    <span className="block truncate text-xs text-fg-subtle">{h.sub}</span>
                  </span>
                  {k === i && <CornerDownLeft size={14} className="text-fg-subtle" />}
                </button>
              </li>,
            ];
          })}
        </ul>
      </div>
    </div>,
    document.body,
  );
};

/* ------------------------------------------------------------------ Shell */

export const Shell = () => {
  const {theme, toggleTheme, admin, signOut} = useApp();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('rva-admin-collapsed') === '1');
  const [mobile, setMobile] = useState(false);
  const [palette, setPalette] = useState(false);
  const [unread, setUnread] = useState(notifications.length);
  const loc = useLocation();
  const nav = useNavigate();
  const current = ALL_NAV.find((n) => (n.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.to)));

  useEffect(() => localStorage.setItem('rva-admin-collapsed', collapsed ? '1' : '0'), [collapsed]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = `${current?.label ?? 'Admin'} · RealtyVA Admin`;
  }, [loc.pathname, current]);

  return (
    <div className="flex min-h-full">
      <aside className={cx('sticky top-0 hidden h-screen shrink-0 border-r border-line bg-surface transition-[width] duration-200 lg:block', collapsed ? 'w-[72px]' : 'w-64')}>
        <Sidebar collapsed={collapsed} />
      </aside>

      {mobile && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="anim-fade absolute inset-0 bg-overlay" onClick={() => setMobile(false)} />
          <aside className="anim-slide absolute inset-y-0 left-0 w-72 border-r border-line bg-surface">
            <IconButton label="Close menu" className="absolute top-3.5 right-3" onClick={() => setMobile(false)}>
              <X size={18} />
            </IconButton>
            <Sidebar collapsed={false} onNavigate={() => setMobile(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-page/85 px-4 backdrop-blur-md sm:px-6">
          <IconButton label="Open menu" className="lg:hidden" onClick={() => setMobile(true)}>
            <MenuIcon size={19} />
          </IconButton>
          <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} className="hidden lg:inline-flex" onClick={() => setCollapsed((c) => !c)}>
            <ChevronsLeft size={18} className={cx('transition-transform', collapsed && 'rotate-180')} />
          </IconButton>

          <button
            onClick={() => setPalette(true)}
            className="flex h-9 w-full max-w-md items-center gap-2.5 rounded-lg border border-line bg-surface px-3 text-sm text-fg-subtle transition-colors hover:border-line-strong"
          >
            <Search size={16} />
            <span className="flex-1 text-left">Search anything…</span>
            <kbd className="hidden rounded border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] sm:inline">Ctrl K</kbd>
          </button>

          <div className="ml-auto flex items-center gap-1">
            <Badge tone="warn" className="mr-2 hidden md:inline-flex">
              Demo data
            </Badge>
            <IconButton label={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}>
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </IconButton>
            <Popover
              trigger={(t) => (
                <IconButton
                  label="Notifications"
                  onClick={() => {
                    t();
                    setUnread(0);
                  }}
                  className="relative"
                >
                  <Bell size={18} />
                  {unread > 0 && <span className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-bad text-[10px] font-bold text-white">{unread}</span>}
                </IconButton>
              )}
            >
              <div className="w-80">
                <div className="flex items-center justify-between px-1 pb-2">
                  <span className="text-sm font-semibold text-fg">Notifications</span>
                  <span className="text-xs text-fg-subtle">Last 24 hours</span>
                </div>
                <NotificationList />
              </div>
            </Popover>
            <Menu
              trigger={(t) => (
                <button onClick={t} className="ml-1 flex items-center gap-2.5 rounded-lg py-1 pr-2 pl-1 hover:bg-surface-3" aria-label="Account menu">
                  <Avatar name={admin.name} size={32} />
                  <span className="hidden text-left leading-tight md:block">
                    <span className="block text-[13px] font-semibold text-fg">{admin.name}</span>
                    <span className="block text-[11px] text-fg-subtle">{admin.role}</span>
                  </span>
                </button>
              )}
              items={[
                {label: 'Admin settings', icon: <UserIcon size={15} />, onClick: () => nav('/settings')},
                'sep',
                {label: 'Sign out', icon: <LogOut size={15} />, onClick: signOut, danger: true},
              ]}
            />
          </div>
        </header>

        <main key={loc.pathname} className="anim-rise mx-auto w-full max-w-[1480px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
};

const NotificationList = () => (
  <ul className="divide-y divide-line">
    {notifications.map((n) => (
      <li key={n.id} className="flex gap-3 px-1 py-3">
        <span className={cx('mt-1.5 size-2 shrink-0 rounded-full', n.tone === 'bad' ? 'bg-bad' : n.tone === 'warn' ? 'bg-warn' : n.tone === 'good' ? 'bg-good' : 'bg-info')} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">{n.title}</div>
          <div className="truncate text-xs text-fg-subtle">{n.body}</div>
        </div>
        <span className="text-[11px] whitespace-nowrap text-fg-subtle">{ago(n.at)}</span>
      </li>
    ))}
  </ul>
);
