import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Blocks, CheckCircle2, PlugZap, RefreshCw, SearchX, Server } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { messageFor } from '../../lib/api';
import { integrationsApi, type MarketplaceList, type MarketplaceProvider } from '../../utils/integrationsApi';
import { Button } from '../common/Button';
import { Notice, SearchField } from '../calendar/shared/ui';
import { ProviderCard, ProviderCardSkeleton } from '../integrations/marketplace/ProviderCard';
import { NangoAdminModal } from '../integrations/marketplace/NangoAdminModal';
import { ProviderDetailsModal } from '../integrations/marketplace/ProviderDetailsModal';
import { nangoAdminApi, type NangoAccess } from '../../utils/nangoAdminApi';
import { useNangoConnect, type ConnectOutcome } from '../integrations/marketplace/useNangoConnect';

/** The backend's page cap; EstatePulse supports far fewer providers than this. */
const LIMIT = 200;

const chip = (active: boolean) =>
  `h-8 px-3 rounded-full text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 ${
    active ? 'bg-brand-500/15 text-brand-200 border-brand-500/40' : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200 hover:border-slate-700'
  }`;

const GRID = 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

const Section: React.FC<{ title: string; count: number; children: React.ReactNode }> = ({ title, count, children }) => (
  <section className="space-y-3">
    <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
      {title}
      <span className="px-1.5 py-0.5 rounded-md bg-slate-800 text-2xs text-slate-300 tabular-nums">{count}</span>
    </h3>
    <div className={GRID}>{children}</div>
  </section>
);

/**
 * Integrations: only the providers EstatePulse actually supports (the backend
 * reads them from Nango), split into what is connected and what can be added.
 */
export const IntegrationsView: React.FC = () => {
  const { can } = useAuth();
  const canEdit = can('integration.update');
  const [params, setParams] = useSearchParams();
  const openId = params.get('integration');

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');

  const [data, setData] = useState<MarketplaceList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailRefresh, setDetailRefresh] = useState(0);
  // Platform operators (NANGO_ADMIN_EMAILS) manage the Nango environment from here; everyone else never sees the button.
  const [nangoAccess, setNangoAccess] = useState<NangoAccess | null>(null);
  const [managingNango, setManagingNango] = useState(false);
  const [setupProvider, setSetupProvider] = useState<string | null>(null);
  const requestId = useRef(0);

  const { connect, reconnect, busyKey } = useNangoConnect();

  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    nangoAdminApi
      .access()
      .then((a) => live && setNangoAccess(a))
      .catch(() => live && setNangoAccess(null));
    return () => {
      live = false;
    };
  }, [canEdit]);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await integrationsApi.listProviders({ status: 'supported', limit: LIMIT, offset: 0 });
      if (id === requestId.current) setData(res);
    } catch (e) {
      if (id === requestId.current) setError(messageFor(e));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const labels = useMemo(() => new Map((data?.categories ?? []).map((c) => [c.id, c.label])), [data]);
  const categoryLabel = useCallback(
    (id: string) => labels.get(id) ?? id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    [labels],
  );

  // The list is small, so search and category filter here, instantly.
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter(
      (p) =>
        (category === 'all' || p.categories.includes(category)) &&
        (!q || p.name.toLowerCase().includes(q) || p.id.includes(q) || p.categories.some((c) => categoryLabel(c).toLowerCase().includes(q))),
    );
  }, [items, search, category, categoryLabel]);

  const isConnected = (p: MarketplaceProvider) => p.connectionCount > 0 || p.connectionSummary === 'attention';
  const connectedItems = visible.filter(isConnected);
  const readyItems = visible.filter((p) => !isConnected(p) && p.readiness === 'ready');
  const setupItems = visible.filter((p) => !isConnected(p) && p.readiness !== 'ready');
  const isNangoAdmin = Boolean(nangoAccess?.allowed);
  const openNango = (provider: string | null) => {
    setSetupProvider(provider);
    setManagingNango(true);
  };
  const categories = data?.categories ?? [];
  const filtered = Boolean(search.trim()) || category !== 'all';

  const open = (providerId: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('integration', providerId);
      return next;
    });
  const close = () =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete('integration');
      return next;
    });

  const refreshAll = () => {
    void load();
    setDetailRefresh((n) => n + 1);
  };

  const afterConnect = (outcome: ConnectOutcome, providerId: string | null) => {
    switch (outcome.kind) {
      case 'connected':
        toast.success(
          outcome.connection.setup && !outcome.connection.setup.complete
            ? `${outcome.connection.providerName} connected. Finish setup to start importing.`
            : `${outcome.connection.providerName} connected.`,
        );
        if (providerId) open(providerId);
        break;
      case 'pending':
        toast.info(outcome.message);
        // The webhook links it shortly; look again then.
        window.setTimeout(refreshAll, 5_000);
        break;
      case 'failed':
        toast.error(outcome.message);
        break;
      case 'cancelled':
        break;
    }
    refreshAll();
  };

  const startConnect = async (providerId: string) => afterConnect(await connect(providerId), providerId);
  const startReconnect = async (connectionId: string) => {
    const outcome = await reconnect(connectionId);
    if (outcome.kind !== 'connected') {
      afterConnect(outcome, null);
      return;
    }
    toast.success(`${outcome.connection.providerName} reconnected.`);
    refreshAll();
  };

  const card = (p: MarketplaceProvider) => (
    <ProviderCard
      key={p.id}
      provider={p}
      categoryLabel={categoryLabel}
      canConnect={canEdit}
      connecting={busyKey === `connect:${p.id}`}
      connectBlocked={busyKey !== null}
      onOpen={() => open(p.id)}
      onConnect={() => void startConnect(p.id)}
      onSetup={isNangoAdmin ? () => openNango(p.id) : undefined}
    />
  );

  return (
    <div className="p-6 max-w-7xl mx-auto text-slate-100 space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="w-11 h-11 rounded-2xl bg-brand-500/10 border border-brand-500/20 text-brand-300 flex items-center justify-center shrink-0">
            <Blocks className="w-5 h-5" />
          </span>
          <div>
            <h2 className="text-xl font-bold text-white tracking-tight">Integrations</h2>
            {data && (
              <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                {data.counts.connectedAccounts} connected · {data.counts.ready} ready to connect
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" icon={<RefreshCw className={loading ? 'animate-spin' : ''} />} onClick={refreshAll} aria-label="Refresh" />
          {isNangoAdmin && (
            <Button variant="secondary" size="sm" icon={<Server />} onClick={() => openNango(null)}>
              Manage Nango
            </Button>
          )}
        </div>
      </header>

      {data && !data.nango.configured && <Notice tone="warning">Integrations aren’t available yet. Please contact support.</Notice>}

      {items.length > 0 && (
        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <SearchField value={search} onChange={setSearch} placeholder="Search integrations" />
          {categories.length > 1 && (
            <div className="flex flex-wrap items-center gap-2" aria-label="Categories">
              <button type="button" className={chip(category === 'all')} onClick={() => setCategory('all')}>
                All
              </button>
              {categories.map((c) => (
                <button key={c.id} type="button" className={chip(category === c.id)} onClick={() => setCategory(c.id)}>
                  {c.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && !loading ? (
        <div role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-8 text-center space-y-3">
          <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
          <div className="text-sm font-semibold text-rose-100">Couldn’t load integrations</div>
          <p className="text-xs text-rose-200/80">{error}</p>
          <Button variant="danger-soft" size="sm" icon={<RefreshCw />} onClick={() => void load()}>
            Retry
          </Button>
        </div>
      ) : loading && !data ? (
        <div className={GRID} aria-busy aria-label="Loading integrations">
          {Array.from({ length: 8 }, (_, i) => (
            <ProviderCardSkeleton key={i} />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center space-y-3">
          {filtered ? <SearchX className="w-6 h-6 text-slate-500 mx-auto" /> : <PlugZap className="w-6 h-6 text-slate-500 mx-auto" />}
          <div className="text-sm font-semibold text-slate-200">{filtered ? 'No matches' : 'No integrations yet'}</div>
          {filtered && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSearch('');
                setCategory('all');
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : (
        <div className={`space-y-8 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {connectedItems.length > 0 && (
            <Section title="Connected" count={connectedItems.length}>
              {connectedItems.map(card)}
            </Section>
          )}
          {readyItems.length > 0 && (
            <Section title={connectedItems.length ? 'Add more' : 'Available'} count={readyItems.length}>
              {readyItems.map(card)}
            </Section>
          )}
          {setupItems.length > 0 && (
            <Section title={isNangoAdmin ? 'Needs setup in Nango' : 'Coming soon'} count={setupItems.length}>
              {setupItems.map(card)}
            </Section>
          )}
        </div>
      )}

      {managingNango && nangoAccess && (
        <NangoAdminModal
          callbackUrl={nangoAccess.oauthCallbackUrl}
          initialProvider={setupProvider}
          onClose={() => setManagingNango(false)}
          onChanged={refreshAll}
        />
      )}

      {openId && (
        <ProviderDetailsModal
          key={openId}
          providerId={openId}
          categoryLabel={categoryLabel}
          canEdit={canEdit}
          busyKey={busyKey}
          refreshKey={detailRefresh}
          onConnect={(id) => void startConnect(id)}
          onReconnect={(id) => void startReconnect(id)}
          onChanged={() => void load()}
          onClose={close}
        />
      )}
    </div>
  );
};
