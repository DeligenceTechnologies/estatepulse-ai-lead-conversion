import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  Blocks,
  CalendarDays,
  CheckCircle2,
  Contact,
  LayoutGrid,
  MessageSquare,
  PlugZap,
  RefreshCw,
  SearchX,
  Server,
  Shapes,
  Wrench,
  Zap,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { messageFor } from '../../lib/api';
import { integrationsApi, primarySyncApi, type IntegrationConnection, type MarketplaceList, type MarketplaceProvider, type PrimarySyncView } from '../../utils/integrationsApi';
import { Button } from '../common/Button';
import { Notice, SearchField } from '../calendar/shared/ui';
import { ProviderCard, ProviderCardSkeleton } from '../integrations/marketplace/ProviderCard';
import { NangoAdminModal } from '../integrations/marketplace/NangoAdminModal';
import { ComingSoonCard, type CustomIntegration } from '../integrations/marketplace/ComingSoonCard';
import { ProviderDetailsModal } from '../integrations/marketplace/ProviderDetailsModal';
import { CustomEmailConnectModal } from '../integrations/marketplace/CustomEmailConnectModal';
import { PrimarySyncCard } from '../integrations/marketplace/PrimarySyncCard';
import { PrimarySyncDialog } from '../integrations/marketplace/PrimarySyncDialog';
import { CustomWebhookCard } from '../integrations/customwebhook/CustomWebhookCard';
import { CustomWebhooksModal } from '../integrations/customwebhook/CustomWebhooksModal';
import { CustomWebhookWizard } from '../integrations/customwebhook/CustomWebhookWizard';
import { customWebhookApi, type CustomWebhook } from '../../utils/customWebhookApi';
import { nangoAdminApi, type NangoAccess } from '../../utils/nangoAdminApi';
import { useNangoConnect, type ConnectOutcome } from '../integrations/marketplace/useNangoConnect';

/** The backend's page cap; RealtyVA supports far fewer providers than this. */
const LIMIT = 200;
/** How often the primary sync card re-reads while leads are still being sent. */
const PRIMARY_POLL_MS = 10_000;

type Tab = 'all' | 'calendar' | 'crm' | 'messaging' | 'other' | 'custom';

/** Used as a CRM by offices (it can be the primary sync app) though the catalog files it elsewhere. */
const CRM_IDS = new Set(['airtable']);

/** Which tab a provider lives under: what it does, not the catalog's category list. */
const tabOf = (p: MarketplaceProvider): Exclude<Tab, 'all' | 'custom'> =>
  p.capabilities.includes('messaging')
    ? 'messaging'
    : p.capabilities.includes('calendar') || p.categories.includes('calendar') || p.categories.includes('scheduling')
      ? 'calendar'
      : p.categories.includes('crm') || p.capabilities.includes('contacts') || CRM_IDS.has(p.id)
        ? 'crm'
        : 'other';

const TABS: { id: Tab; label: string; icon: LucideIcon; blurb: string }[] = [
  { id: 'all', label: 'All', icon: LayoutGrid, blurb: 'Every app RealtyVA connects to.' },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays, blurb: 'Let the AI agent book meetings into your calendar, with availability kept in sync.' },
  { id: 'crm', label: 'CRM', icon: Contact, blurb: 'Import contacts from your CRM. Choose one app for primary sync to keep an up-to-date copy of your approved leads there.' },
  { id: 'messaging', label: 'Messaging', icon: MessageSquare, blurb: 'Lead alerts in your team chat, and the RealtyVA assistant in a direct message.' },
  { id: 'other', label: 'Other', icon: Shapes, blurb: 'Forms, sheets and tables that send new leads straight to RealtyVA.' },
  { id: 'custom', label: 'Custom', icon: Wrench, blurb: 'Integrations built by RealtyVA for apps outside the marketplace.' },
];
const isTab = (v: string | null): v is Tab => TABS.some((t) => t.id === v);

/** Built in-house rather than through Nango and not on this build yet. */
const CUSTOM: CustomIntegration[] = [
  {
    id: 'boldtrail',
    name: 'BoldTrail',
    tagline: 'Bring your BoldTrail (kvCORE) contacts in as leads and keep them up to date.',
    icon: Zap,
    features: ['Imports contacts as leads', 'Keeps lead status in sync'],
  },
];

/** Built in-house and available: the Custom Webhook card (its own API, not the marketplace). */
const CUSTOM_WEBHOOK = { name: 'Webhook', keywords: ['webhook', 'zapier', 'make', 'json', 'api', 'custom'] };

/** A small count pill in the header ("3 connected"). */
const Stat: React.FC<{ icon: React.ReactNode; label: string; value: number; tone: string }> = ({ icon, label, value, tone }) => (
  <span className="inline-flex items-center gap-1.5 h-8 rounded-full border border-slate-800 bg-slate-900/70 px-3 text-xs text-slate-400 whitespace-nowrap">
    <span className={tone}>{icon}</span>
    <span className="font-semibold text-white tabular-nums">{value}</span>
    {label}
  </span>
);

const GRID = 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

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
 * Integrations: only the providers RealtyVA actually supports (the backend
 * reads them from Nango), split into what is connected and what can be added.
 */
export const IntegrationsView: React.FC = () => {
  const { can } = useAuth();
  const canEdit = can('integration.update');
  const [params, setParams] = useSearchParams();
  const openId = params.get('integration');

  const [search, setSearch] = useState('');
  const tabParam = params.get('tab');
  const tab: Tab = isTab(tabParam) ? tabParam : 'all';
  const setTab = (next: Tab) =>
    setParams((p) => {
      const q = new URLSearchParams(p);
      if (next === 'all') q.delete('tab');
      else q.set('tab', next);
      return q;
    });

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
  /** The login form of a provider connected with a typed login (custom email): a new account, or one to update. */
  const [loginFor, setLoginFor] = useState<{ providerId: string; connection: IntegrationConnection | null } | null>(null);

  // Primary sync: the one app that keeps a copy of the organization's approved leads.
  const [primaryView, setPrimaryView] = useState<PrimarySyncView | null>(null);
  /** The open primary sync dialog; returnTo reopens that provider's details when it closes. */
  const [primaryDialog, setPrimaryDialog] = useState<{ connectionId: string | null; mode: 'change' | 'connect'; returnTo: string | null } | null>(null);
  const loadPrimary = useCallback(async (): Promise<PrimarySyncView | null> => {
    try {
      const next = await primarySyncApi.view();
      setPrimaryView(next);
      return next;
    } catch {
      // The card is extra: the page works without it.
      setPrimaryView(null);
      return null;
    }
  }, []);
  useEffect(() => {
    void loadPrimary();
  }, [loadPrimary]);
  const copying = Boolean(primaryView?.primary && !primaryView.primary.error && primaryView.primary.counts.waiting > 0);
  useEffect(() => {
    if (!copying || primaryDialog) return;
    const t = window.setTimeout(() => void loadPrimary(), PRIMARY_POLL_MS);
    return () => window.clearTimeout(t);
  }, [copying, primaryDialog, primaryView, loadPrimary]);

  // Custom webhooks: the card's summary, the manage list and the setup wizard.
  const [webhooks, setWebhooks] = useState<CustomWebhook[] | null>(null);
  const [managingWebhooks, setManagingWebhooks] = useState(false);
  /** undefined = closed; null = a new webhook; an id = that webhook's mapper. */
  const [wizardFor, setWizardFor] = useState<string | null | undefined>(undefined);
  const [webhooksRefresh, setWebhooksRefresh] = useState(0);
  const loadWebhooks = useCallback(() => {
    customWebhookApi.list().then(setWebhooks, () => setWebhooks(null));
  }, []);
  useEffect(loadWebhooks, [loadWebhooks]);
  const webhooksChanged = useCallback(() => {
    loadWebhooks();
    setWebhooksRefresh((n) => n + 1);
  }, [loadWebhooks]);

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

  const q = search.trim().toLowerCase();
  const matches = useCallback(
    (name: string, extra: string[]) => !q || name.toLowerCase().includes(q) || extra.some((x) => x.toLowerCase().includes(q)),
    [q],
  );

  // The list is small, so search and tab filter here, instantly.
  const searched = useMemo(
    () => items.filter((p) => matches(p.name, [p.id, ...p.categories.map(categoryLabel)])),
    [items, matches, categoryLabel],
  );
  const visible = useMemo(
    () => (tab === 'all' ? searched : tab === 'custom' ? [] : searched.filter((p) => tabOf(p) === tab)),
    [searched, tab],
  );
  const inCustomTab = tab === 'all' || tab === 'custom';
  const webhookVisible = inCustomTab && matches(CUSTOM_WEBHOOK.name, CUSTOM_WEBHOOK.keywords);
  const customVisible = inCustomTab ? CUSTOM.filter((c) => matches(c.name, [c.tagline])) : [];
  const customCount = CUSTOM.length + 1;
  const tabCount = (t: Tab): number =>
    t === 'custom' ? customCount : t === 'all' ? items.length + customCount : items.filter((p) => tabOf(p) === t).length;

  const isConnected = (p: MarketplaceProvider) => p.connectionCount > 0 || p.connectionSummary === 'attention';
  const connectedItems = visible.filter(isConnected);
  const readyItems = visible.filter((p) => !isConnected(p) && p.readiness === 'ready');
  const setupItems = visible.filter((p) => !isConnected(p) && p.readiness !== 'ready');
  const attention = items.filter((p) => p.connectionSummary === 'attention').length;
  const isNangoAdmin = Boolean(nangoAccess?.allowed);
  const openNango = (provider: string | null) => {
    setSetupProvider(provider);
    setManagingNango(true);
  };
  const filtered = Boolean(search.trim()) || tab !== 'all';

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
    void loadPrimary();
    loadWebhooks();
    setDetailRefresh((n) => n + 1);
  };

  /** Right after connecting an app that can be primary, ask whether to use it; then show its details. */
  const offerPrimary = async (connectionId: string, providerId: string | null) => {
    const next = await loadPrimary();
    if (next?.candidates.some((c) => c.connectionId === connectionId)) {
      setPrimaryDialog({ connectionId, mode: 'connect', returnTo: providerId });
    } else if (providerId) {
      open(providerId);
    }
  };

  const closePrimaryDialog = () => {
    const returnTo = primaryDialog?.returnTo ?? null;
    setPrimaryDialog(null);
    if (returnTo) open(returnTo);
  };

  const afterConnect = (outcome: ConnectOutcome, providerId: string | null) => {
    switch (outcome.kind) {
      case 'connected':
        toast.success(
          outcome.connection.setup && !outcome.connection.setup.complete
            ? `${outcome.connection.providerName} connected. Finish setup to start importing.`
            : `${outcome.connection.providerName} connected.`,
        );
        if (canEdit && outcome.connection.canBePrimary) void offerPrimary(outcome.connection.id, providerId);
        else if (providerId) open(providerId);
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
        if (outcome.hint) toast.info(outcome.hint);
        break;
    }
    refreshAll();
  };

  const byLogin = (providerId: string) => items.find((p) => p.id === providerId)?.connectMode === 'credentials';

  const startConnect = async (providerId: string) => {
    if (byLogin(providerId)) {
      setLoginFor({ providerId, connection: null });
      return;
    }
    afterConnect(await connect(providerId), providerId);
  };
  const startReconnect = async (connection: IntegrationConnection) => {
    if (byLogin(connection.provider)) {
      setLoginFor({ providerId: connection.provider, connection });
      return;
    }
    const outcome = await reconnect(connection.id);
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
    <div className="p-4 sm:p-6 max-w-7xl mx-auto text-slate-100 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-400 to-brand-700 text-on-accent grid place-items-center shrink-0 shadow-md shadow-brand-500/20">
            <Blocks className="w-[18px] h-[18px]" />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-white tracking-tight leading-tight">Integrations</h2>
            <p className="text-xs text-slate-400 truncate">Connect lead sources and calendars.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <>
              <Stat icon={<CheckCircle2 className="w-3.5 h-3.5" />} tone="text-emerald-300" label="connected" value={data.counts.connectedAccounts} />
              <Stat icon={<PlugZap className="w-3.5 h-3.5" />} tone="text-sky-300" label="ready" value={data.counts.ready} />
              {attention > 0 && <Stat icon={<AlertTriangle className="w-3.5 h-3.5" />} tone="text-amber-300" label="need attention" value={attention} />}
            </>
          )}
          <Button variant="ghost" size="sm" icon={<RefreshCw className={loading ? 'animate-spin' : ''} />} onClick={refreshAll} aria-label="Refresh" title="Refresh" />
          {isNangoAdmin && (
            <Button variant="secondary" size="sm" icon={<Server />} onClick={() => openNango(null)}>
              Manage Nango
            </Button>
          )}
        </div>
      </header>

      {data && !data.nango.configured && <Notice tone="warning">Integrations aren’t available yet. Please contact support.</Notice>}

      {primaryView && (
        <PrimarySyncCard
          view={primaryView}
          canEdit={canEdit}
          onChoose={(connectionId) => setPrimaryDialog({ connectionId, mode: 'change', returnTo: null })}
          onChanged={(next) => {
            setPrimaryView(next);
            setDetailRefresh((n) => n + 1);
          }}
        />
      )}

      {(items.length > 0 || !loading) && (
        <div className="space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            <div role="tablist" aria-label="Integration types" className="flex gap-1 p-1 rounded-xl border border-slate-800 bg-slate-900/70 overflow-x-auto custom-scrollbar">
              {TABS.map((t) => {
                const Icon = t.icon;
                const active = t.id === tab;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(t.id)}
                    title={t.blurb}
                    className={`shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 ${
                      active ? 'bg-brand-600 text-on-accent shadow-md shadow-brand-500/25' : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden />
                    {t.label}
                    <span
                      className={`text-2xs font-bold tabular-nums px-1.5 rounded-full ${active ? 'bg-black/20 text-on-accent' : 'bg-slate-800 text-slate-400'}`}
                    >
                      {tabCount(t.id)}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="lg:ml-auto lg:w-72">
              <SearchField value={search} onChange={setSearch} placeholder="Search integrations" />
            </div>
          </div>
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
      ) : visible.length === 0 && customVisible.length === 0 && !webhookVisible ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center space-y-3">
          {filtered ? <SearchX className="w-6 h-6 text-slate-500 mx-auto" /> : <PlugZap className="w-6 h-6 text-slate-500 mx-auto" />}
          <div className="text-sm font-semibold text-slate-200">{filtered ? 'No matches' : 'No integrations yet'}</div>
          {filtered && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSearch('');
                setTab('all');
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
          {(webhookVisible || customVisible.length > 0) && (
            <Section title={tab === 'custom' ? 'Built by RealtyVA' : 'Custom'} count={customVisible.length + (webhookVisible ? 1 : 0)}>
              {webhookVisible && (
                <CustomWebhookCard
                  webhooks={webhooks}
                  canEdit={canEdit}
                  onOpen={() => setManagingWebhooks(true)}
                  onCreate={() => setWizardFor(null)}
                />
              )}
              {customVisible.map((c) => (
                <ComingSoonCard key={c.id} integration={c} />
              ))}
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

      {managingWebhooks && wizardFor === undefined && (
        <CustomWebhooksModal
          canEdit={canEdit}
          refreshKey={webhooksRefresh}
          onClose={() => setManagingWebhooks(false)}
          onOpenWizard={(id) => setWizardFor(id)}
          onChanged={loadWebhooks}
        />
      )}

      {wizardFor !== undefined && (
        <CustomWebhookWizard
          key={wizardFor ?? 'new'}
          webhookId={wizardFor}
          onClose={() => setWizardFor(undefined)}
          onChanged={webhooksChanged}
        />
      )}

      {loginFor && (
        <CustomEmailConnectModal
          providerId={loginFor.providerId}
          connection={loginFor.connection}
          onClose={() => setLoginFor(null)}
          onDone={(saved) => {
            const updating = Boolean(loginFor.connection);
            setLoginFor(null);
            toast.success(updating ? `Login updated for ${saved.accountEmail ?? saved.providerName}.` : `${saved.accountEmail ?? saved.providerName} connected. Ask RealtyVA can use it now.`);
            if (!updating) open(saved.provider);
            refreshAll();
          }}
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
          onReconnect={(c) => void startReconnect(c)}
          onChanged={() => {
            void load();
            void loadPrimary();
          }}
          onMakePrimary={
            canEdit
              ? (connectionId) => {
                  const returnTo = openId;
                  close();
                  setPrimaryDialog({ connectionId, mode: 'change', returnTo });
                }
              : undefined
          }
          onClose={close}
        />
      )}

      {primaryDialog && primaryView && (
        <PrimarySyncDialog
          view={primaryView}
          connectionId={primaryDialog.connectionId}
          mode={primaryDialog.mode}
          onClose={closePrimaryDialog}
          onSaved={(next) => {
            setPrimaryView(next);
            setDetailRefresh((n) => n + 1);
            void load();
            closePrimaryDialog();
          }}
        />
      )}
    </div>
  );
};
