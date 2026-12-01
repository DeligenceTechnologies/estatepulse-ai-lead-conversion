import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plug } from 'lucide-react';
import { getConnectedApps, isBroken, type AppState, type ConnectedApp, type ConnectedAppsDTO } from '../../utils/connectedAppsApi';

const REFRESH_MS = 60_000;

const DOT: Record<AppState, string> = {
  connected: 'bg-emerald-400',
  syncing: 'bg-sky-400 animate-pulse',
  error: 'bg-amber-400',
  needs_reconnect: 'bg-rose-500',
};

const STATE_TEXT: Record<AppState, string> = {
  connected: 'Connected',
  syncing: 'Syncing…',
  error: 'Not syncing',
  needs_reconnect: 'Disconnected',
};

/** The line under an app's name: what is wrong, or whose account it is. */
const subline = (app: ConnectedApp): string => (app.state === 'connected' && app.account ? app.account : STATE_TEXT[app.state]);

interface Props {
  collapsed: boolean;
  /** Called after a navigation, so the phone drawer closes. */
  onNavigate: () => void;
}

/**
 * The sidebar's Connected apps: every app the office connected, with a dot for whether it works.
 * Everyone sees it, since a broken calendar or phone line stops everyone's work; only people who
 * may manage integrations get the Reconnect button, which opens the page where it is fixed.
 * Refreshed every minute and whenever the window comes back into focus.
 */
export const ConnectedApps: React.FC<Props> = ({ collapsed, onNavigate }) => {
  const navigate = useNavigate();
  const [data, setData] = useState<ConnectedAppsDTO | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void getConnectedApps()
        .then((d) => alive && setData(d))
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    window.addEventListener('focus', load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, []);

  if (!data) return null;
  return (
    <ConnectedAppsView
      data={data}
      collapsed={collapsed}
      onOpen={(path) => {
        navigate(path);
        onNavigate();
      }}
    />
  );
};

/** The list itself, from data already loaded. */
export const ConnectedAppsView: React.FC<{ data: ConnectedAppsDTO; collapsed: boolean; onOpen: (path: string) => void }> = ({ data, collapsed, onOpen: open }) => {
  if (data.apps.length === 0) return null;
  const broken = data.apps.filter(isBroken);

  const healthy = data.apps.length - broken.length;

  return (
    <div className="mt-4">
      <div className={`flex items-center gap-2 px-2.5 mb-1.5 ${collapsed ? 'lg:sr-only' : ''}`}>
        <p className="text-2xs font-bold uppercase tracking-wider text-slate-500">Connected apps</p>
        <span aria-hidden className="flex-1 h-px bg-slate-800/80" />
      </div>
      {collapsed && <div aria-hidden className="hidden lg:block mx-3 mb-2 border-t border-slate-800" />}

      {/* The icon rail: one plug, red when anything needs attention. */}
      {collapsed && (
        <button
          type="button"
          onClick={() => open(data.canReconnect && broken[0] ? broken[0].reconnectPath : '/integrations')}
          title={broken.length ? broken.map((a) => `${a.label}: ${STATE_TEXT[a.state]}`).join('\n') : 'All apps connected'}
          aria-label={broken.length ? `${broken.length} connected app${broken.length === 1 ? '' : 's'} need attention` : 'All apps connected'}
          className="hidden lg:flex relative w-full h-11 items-center justify-center rounded-xl cursor-pointer group"
        >
          <span className="grid place-items-center w-8 h-8 rounded-lg bg-slate-800/70 text-slate-400 group-hover:text-emerald-300 transition-colors">
            <Plug className="w-4 h-4" aria-hidden />
          </span>
          <span aria-hidden className={`absolute top-1.5 right-2.5 w-2 h-2 rounded-full ring-2 ring-slate-900 ${broken.length ? 'bg-rose-500' : 'bg-emerald-400'}`} />
        </button>
      )}

      <div className={`mx-0.5 rounded-xl border bg-slate-950/40 ${broken.length ? 'border-rose-500/30' : 'border-slate-800'} ${collapsed ? 'lg:hidden' : ''}`}>
        {/* Health summary: how many of the office's apps are working right now. */}
        <div className="flex items-center gap-2 px-2.5 pt-2 pb-1.5">
          <span className="relative flex w-2 h-2" aria-hidden>
            {broken.length === 0 && <span className="absolute inset-0 rounded-full bg-emerald-400 opacity-60 animate-ping" />}
            <span className={`relative w-2 h-2 rounded-full ${broken.length ? 'bg-rose-500' : 'bg-emerald-400'}`} />
          </span>
          <span className={`text-2xs font-semibold ${broken.length ? 'text-rose-300' : 'text-slate-400'}`}>
            {broken.length
              ? `${broken.length} need${broken.length === 1 ? 's' : ''} attention`
              : 'All systems running'}
          </span>
          <span className="ml-auto text-2xs font-bold tabular-nums text-slate-500">
            {healthy}/{data.apps.length}
          </span>
        </div>
        <ul className="flex flex-col list-none border-t border-slate-800/70 py-1">
          {data.apps.map((app) => (
            <li key={app.id} className="flex items-center gap-2.5 px-2.5 py-1.5" title={app.message ?? undefined}>
              <span aria-hidden className={`shrink-0 w-2 h-2 rounded-full ${DOT[app.state]}`} />
              <span className="flex-1 min-w-0 leading-tight">
                <span className="block text-sm font-semibold text-slate-300 truncate">{app.label}</span>
                <span className={`block text-2xs truncate ${isBroken(app) ? 'text-rose-300' : 'text-slate-500'}`}>{subline(app)}</span>
              </span>
              {isBroken(app) && data.canReconnect && (
                <button
                  type="button"
                  onClick={() => open(app.reconnectPath)}
                  className="shrink-0 text-2xs font-bold px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                >
                  Reconnect
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
