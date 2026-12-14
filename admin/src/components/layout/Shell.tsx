import {ChevronsLeft, LogOut, Menu as MenuIcon, Moon, Search, Sun, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {NavLink, Outlet, useLocation} from 'react-router-dom';
import {apiFetch} from '@/lib/api';
import {useApp} from '@/lib/app';
import {cx} from '@/lib/format';
import {Avatar, IconButton, Menu} from '../ui';
import {CommandPalette} from './CommandPalette';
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

/** Live counts shown on nav items: support requests waiting on us. Polled every minute. */
const useNavBadges = (): Record<string, number> => {
  const [badges, setBadges] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    const load = () =>
      apiFetch<{open: number}>('/admin/support/counts')
        .then((c) => live && setBadges({'/support': c.open}))
        .catch(() => undefined);
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return badges;
};

const Sidebar = ({collapsed, onNavigate, onToggle}: {collapsed: boolean; onNavigate?: () => void; onToggle?: () => void}) => {
  const badges = useNavBadges();
  return (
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
                        {!collapsed && (badges[it.to] ?? it.badge) ? <span className="rounded-full bg-bad px-1.5 text-[11px] font-semibold text-white tnum">{badges[it.to] ?? it.badge}</span> : null}
                        {!collapsed && it.soon ? <span className="rounded-full border border-line px-1.5 text-[10px] font-medium text-fg-subtle">Soon</span> : null}
                        {collapsed && (badges[it.to] ?? it.badge) ? <span className="absolute top-1 right-1 size-2 rounded-full bg-bad" /> : null}
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {onToggle && (
        <div className="border-t border-line p-3">
          <button
            onClick={onToggle}
            title={collapsed ? 'Expand sidebar' : undefined}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cx('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg', collapsed && 'justify-center')}
          >
            <ChevronsLeft size={18} className={cx('transition-transform', collapsed && 'rotate-180')} />
            {!collapsed && <span>Collapse</span>}
          </button>
        </div>
      )}
    </nav>
  );
};

/* ------------------------------------------------------------------ Shell */

export const Shell = () => {
  const {theme, toggleTheme, admin, signOut} = useApp();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('rva-admin-collapsed') === '1');
  const [mobile, setMobile] = useState(false);
  const [palette, setPalette] = useState(false);
  const loc = useLocation();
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
        <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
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

          <button
            onClick={() => setPalette(true)}
            className="flex h-9 w-full max-w-md items-center gap-2.5 rounded-lg border border-line bg-surface px-3 text-sm text-fg-subtle transition-colors hover:border-line-strong"
          >
            <Search size={16} />
            <span className="flex-1 truncate text-left">Search brokerages, people, leads…</span>
            <kbd className="hidden rounded border border-line bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] sm:inline">Ctrl K</kbd>
          </button>

          <div className="ml-auto flex items-center gap-1">
            <IconButton label={theme === 'dark' ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}>
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </IconButton>
            <Menu
              trigger={(t) => (
                <button onClick={t} className="ml-1 flex items-center gap-2.5 rounded-lg py-1 pr-2 pl-1 hover:bg-surface-3" aria-label="Account menu">
                  <Avatar name={admin.name} size={32} />
                  <span className="hidden text-left leading-tight md:block">
                    <span className="block text-[13px] font-semibold text-fg">{admin.name}</span>
                    <span className="block max-w-44 truncate text-[11px] text-fg-subtle" title={admin.email}>
                      {admin.email}
                    </span>
                  </span>
                </button>
              )}
              items={[{label: 'Sign out', icon: <LogOut size={15} />, onClick: signOut, danger: true}]}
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
