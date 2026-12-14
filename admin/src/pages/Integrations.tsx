import {AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, FileKey2, Pencil, Plus, PlugZap, RefreshCw, Search, Server, Trash2, Users, Wand2, XCircle} from 'lucide-react';
import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react';
import {Badge, Button, Card, CardHeader, Drawer, Empty, IconButton, Input, Modal, PageHeader, StatusPill, Tabs, useConfirm, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {cx, num, timeAgo} from '@/lib/format';
import {
  breaksConnections,
  describeApp,
  envSnippet,
  HEALTH_ORDER,
  HEALTH_TONE,
  integrationProblem,
  nangoApi,
  type AppView,
  type CatalogEntry,
  type EnvApplyResult,
  type EnvSetup,
  type EnvSetupRow,
  type ManagedIntegration,
  type NangoStatus,
} from '@/lib/nango';
import {AppDrawerBody, AppDrawerTitle} from './IntegrationAppDrawer';
import {AddForm, CopyField, DeleteForm, EditForm, Logo, Notice} from './NangoForms';

const SEARCH_DEBOUNCE_MS = 300;
const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server.');
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

type Filter = 'all' | 'action' | 'live';
/** The right-hand panel: one supported app, Nango's catalog, or another integration's settings. */
type Panel = {kind: 'app'; provider: string} | {kind: 'catalog'; entry: CatalogEntry | null} | {kind: 'edit'; integration: ManagedIntegration} | null;

/**
 * Integrations, for RealtyVA staff: is Nango up, which apps customers can connect, and what is left
 * to do for the rest. OAuth keys come from the backend .env (read live); one click applies them.
 */
export const Integrations = () => {
  const toast = useToast();
  const {ask, node: confirmNode} = useConfirm();
  const [status, setStatus] = useState<NangoStatus | null>(null);
  const [list, setList] = useState<ManagedIntegration[] | null>(null);
  const [setup, setSetup] = useState<EnvSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [panel, setPanel] = useState<Panel>(null);
  const [deleting, setDeleting] = useState<ManagedIntegration | null>(null);
  const [busy, setBusy] = useState(false);
  /** 'all' or the provider being applied. */
  const [applying, setApplying] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [s, l, e] = await Promise.allSettled([nangoApi.status(), nangoApi.list(), nangoApi.envSetup()]);
    if (s.status === 'fulfilled') setStatus(s.value);
    if (l.status === 'fulfilled') setList(l.value);
    if (e.status === 'fulfilled') setSetup(e.value);
    const failed = [s, l, e].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    setError(failed ? errorText(failed.reason) : null);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const apps = useMemo<AppView[]>(
    () =>
      (setup?.rows ?? [])
        .map((r) => describeApp(r, list?.find((i) => i.uniqueKey === r.nango.uniqueKey) ?? null))
        .sort((a, b) => HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health) || a.row.displayName.localeCompare(b.row.displayName)),
    [setup, list],
  );
  const others = useMemo(() => (list ?? []).filter((i) => !apps.some((a) => a.integration?.uniqueKey === i.uniqueKey)), [list, apps]);
  const live = apps.filter((a) => a.health === 'live');
  const action = apps.filter((a) => a.health !== 'live');
  const pending = (setup?.rows ?? []).filter((r) => r.action);
  const connected = (list ?? []).reduce((n, i) => n + i.liveConnections, 0);
  const shown = filter === 'live' ? live : filter === 'action' ? action : apps;
  const online = Boolean(status?.configured && status.reachable);
  const openApp = panel?.kind === 'app' ? apps.find((a) => a.row.provider === panel.provider) : undefined;

  /* ---------------------------------------------------------- apply */

  const report = (results: EnvApplyResult[]) => {
    const n = (o: EnvApplyResult['outcome']) => results.filter((r) => r.outcome === o).length;
    const failed = results.filter((r) => r.outcome === 'failed' || r.outcome === 'invalid_env');
    const parts = [n('created') && `${n('created')} added`, n('updated') && `${n('updated')} updated`].filter(Boolean).join(', ');
    if (failed.length) toast(`Could not set up ${failed.map((r) => r.displayName).join(', ')}${parts ? ` (${parts})` : ''}. Open it to see why.`, 'bad');
    else toast(parts ? `Done: ${parts}` : 'Nothing to change: Nango already matches the .env');
  };

  const run = async (providers: string[] | undefined) => {
    setApplying(providers?.length === 1 ? providers[0] : 'all');
    try {
      const {results, setup: next} = await nangoApi.applyEnv(providers);
      setSetup(next);
      report(results);
      void load();
    } catch (e) {
      toast(errorText(e), 'bad');
    } finally {
      setApplying(null);
    }
  };

  /** Swapping the OAuth app under connected customers makes them reconnect: asked first. */
  const apply = (rows: EnvSetupRow[], providers: string[] | undefined) => {
    const risky = rows.filter(breaksConnections);
    if (!risky.length) return void run(providers);
    ask({
      title: 'Customers will have to reconnect',
      body: (
        <>
          The .env has a different OAuth app for{' '}
          {risky.map((r, i) => (
            <span key={r.provider}>
              {i > 0 && ', '}
              <strong className="text-fg">{r.displayName}</strong> ({plural(r.nango.liveConnections, 'account')})
            </span>
          ))}
          . Accounts connected with the old app stop syncing until their owners connect again.
        </>
      ),
      cta: 'Apply anyway',
      danger: true,
      run: () => void run(providers),
    });
  };

  /* ---------------------------------------------------------- render */

  return (
    <>
      <PageHeader
        title="Integrations"
        sub="The apps customers can connect to bring in leads, and their setup in Nango."
        actions={
          <>
            <IconButton label="Refresh" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={16} className={cx(loading && 'animate-spin')} />
            </IconButton>
            <Button icon={<Plus size={15} />} disabled={!online} title={online ? 'Add any provider Nango supports' : 'Nango is not reachable'} onClick={() => setPanel({kind: 'catalog', entry: null})}>
              Add from Nango catalog
            </Button>
          </>
        }
      />

      {error && (
        <div className="mb-4">
          <Notice tone="bad">{error}</Notice>
        </div>
      )}

      <Overview
        status={status}
        apps={apps.length}
        live={live.length}
        action={action.length}
        connected={connected}
        pending={pending.length}
        applying={applying === 'all'}
        disabled={!online || applying !== null}
        onApplyAll={() => apply(pending, undefined)}
        onFilter={setFilter}
      />

      {/* The apps RealtyVA imports from. */}
      <Card pad={false} className="mt-4">
        <div className="px-5 pt-5">
          <CardHeader title="Apps customers can connect" sub="Click an app to see what it needs and set it up." />
        </div>
        <div className="px-3">
          <Tabs
            value={filter}
            onChange={setFilter}
            tabs={[
              {value: 'all', label: 'All', count: apps.length},
              {value: 'action', label: 'Needs action', count: action.length},
              {value: 'live', label: 'Live', count: live.length},
            ]}
          />
        </div>
        {!setup ? (
          error ? (
            <Empty icon={<PlugZap size={18} />} title="Could not load the apps" body="Check that Nango is running, then refresh." />
          ) : (
            <div className="space-y-2 p-4">
              {Array.from({length: 6}, (_, i) => (
                <div key={i} className="h-14 animate-pulse rounded-lg bg-surface-2" />
              ))}
            </div>
          )
        ) : shown.length === 0 ? (
          <Empty
            icon={filter === 'action' ? <CheckCircle2 size={18} /> : <PlugZap size={18} />}
            title={filter === 'action' ? 'Nothing to do' : 'No live apps yet'}
            body={filter === 'action' ? 'Every app is live.' : 'Set up an app from the “Needs action” tab.'}
          />
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((a) => (
              <AppRow
                key={a.row.provider}
                app={a}
                applying={applying === a.row.provider}
                disabled={!online || applying !== null}
                onOpen={() => setPanel({kind: 'app', provider: a.row.provider})}
                onApply={() => apply([a.row], [a.row.provider])}
              />
            ))}
          </ul>
        )}
      </Card>

      {/* Everything else in Nango: shown only when there is something. */}
      {others.length > 0 && (
        <Card pad={false} className="mt-4">
          <div className="p-5">
            <h2 className="text-[15px] font-semibold text-fg">Other integrations in Nango</h2>
            <p className="mt-0.5 text-[13px] text-fg-muted">Added from Nango’s catalog. RealtyVA does not import from these, so customers don’t see them.</p>
          </div>
          <ul className="divide-y divide-line border-t border-line">
            {others.map((i) => {
              const problem = integrationProblem(i);
              return (
                <li key={i.uniqueKey} className="flex items-center gap-3 px-5 py-3">
                  <Logo url={i.logoUrl} name={i.displayName} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-fg">{i.displayName}</div>
                    <div className="truncate font-mono text-[11px] text-fg-subtle">{i.uniqueKey}</div>
                  </div>
                  {problem ? <StatusPill tone="bad">Needs fixing</StatusPill> : <Badge>{i.supported ? 'Extra copy' : 'Not imported'}</Badge>}
                  {i.liveConnections > 0 && <span className="hidden text-xs text-fg-subtle sm:inline">{plural(i.liveConnections, 'account')}</span>}
                  <IconButton label={`Edit ${i.displayName}`} onClick={() => setPanel({kind: 'edit', integration: i})}>
                    <Pencil size={15} />
                  </IconButton>
                  <IconButton label={`Remove ${i.displayName}`} onClick={() => setDeleting(i)}>
                    <Trash2 size={15} />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {/* URLs and the .env, for whoever sets up providers. */}
      {status && (
        <Card pad={false} className="mt-4">
          <button onClick={() => setShowDetails((v) => !v)} className="flex w-full items-center justify-between gap-3 p-5 text-left" aria-expanded={showDetails}>
            <div>
              <h2 className="text-[15px] font-semibold text-fg">Connection details</h2>
              <p className="mt-0.5 text-[13px] text-fg-muted">Redirect and webhook URLs to register, and the .env lines still missing.</p>
            </div>
            <ChevronDown size={18} className={cx('shrink-0 text-fg-subtle transition-transform', showDetails && 'rotate-180')} />
          </button>
          {showDetails && <ConnectionDetails status={status} setup={setup} />}
        </Card>
      )}

      {/* Panels */}
      <Drawer
        open={panel !== null}
        onClose={() => !busy && setPanel(null)}
        width={600}
        title={
          panel?.kind === 'app' && openApp ? (
            <AppDrawerTitle app={openApp} />
          ) : panel?.kind === 'edit' ? (
            panel.integration.displayName
          ) : panel?.kind === 'catalog' && panel.entry ? (
            `Add ${panel.entry.displayName}`
          ) : (
            'Add from Nango catalog'
          )
        }
        sub={panel?.kind === 'edit' ? <span className="font-mono">{panel.integration.uniqueKey}</span> : panel?.kind === 'catalog' ? 'Any provider Nango supports' : undefined}
      >
        {panel?.kind === 'app' && openApp && status && (
          <AppDrawerBody
            key={openApp.row.provider}
            app={openApp}
            callbackUrl={status.oauthCallbackUrl}
            applying={applying === openApp.row.provider}
            onApply={() => apply([openApp.row], [openApp.row.provider])}
            onRecheck={() => void load()}
            rechecking={loading}
            onChanged={() => void load()}
            onDelete={setDeleting}
            busy={setBusy}
          />
        )}
        {panel?.kind === 'catalog' && !panel.entry && <CatalogSearch onPick={(entry) => setPanel({kind: 'catalog', entry})} />}
        {panel?.kind === 'catalog' && panel.entry && status && (
          <AddForm
            entry={panel.entry}
            callbackUrl={status.oauthCallbackUrl}
            busy={setBusy}
            onBack={() => setPanel({kind: 'catalog', entry: null})}
            onDone={() => {
              setPanel(null);
              void load();
            }}
          />
        )}
        {panel?.kind === 'edit' && (
          <EditForm
            uniqueKey={panel.integration.uniqueKey}
            busy={setBusy}
            onCancel={() => setPanel(null)}
            onDone={() => {
              setPanel(null);
              void load();
            }}
          />
        )}
      </Drawer>

      <Modal open={deleting !== null} onClose={() => !busy && setDeleting(null)} title={deleting ? `Remove ${deleting.displayName}?` : ''}>
        {deleting && (
          <DeleteForm
            integration={deleting}
            busy={setBusy}
            onCancel={() => setDeleting(null)}
            onDone={() => {
              if (panel?.kind === 'edit') setPanel(null);
              setDeleting(null);
              void load();
            }}
          />
        )}
      </Modal>
      {confirmNode}
    </>
  );
};

/* ------------------------------------------------------------ overview */

const Tile = ({value, label, hint, tone, icon, onClick}: {value: ReactNode; label: string; hint: string; tone: 'good' | 'warn' | 'neutral'; icon: ReactNode; onClick?: () => void}) => (
  <button
    onClick={onClick}
    disabled={!onClick}
    className={cx(
      'flex items-start gap-3 rounded-xl border p-4 text-left transition-colors enabled:hover:bg-surface-2',
      tone === 'good' && 'border-good/25',
      tone === 'warn' && 'border-warn/40 bg-warn-soft/40',
      tone === 'neutral' && 'border-line',
    )}
  >
    <span
      className={cx(
        'grid size-9 shrink-0 place-items-center rounded-lg',
        tone === 'good' && 'bg-good-soft text-good-ink',
        tone === 'warn' && 'bg-warn-soft text-warn-ink',
        tone === 'neutral' && 'bg-surface-3 text-fg-muted',
      )}
    >
      {icon}
    </span>
    <span className="min-w-0">
      <span className="block text-2xl leading-tight font-bold text-fg tnum">{value}</span>
      <span className="block text-sm font-medium text-fg-body">{label}</span>
      <span className="block text-xs text-fg-subtle">{hint}</span>
    </span>
  </button>
);

/** Nango's health in one line, three numbers, and the one button that does the most. */
const Overview = ({
  status,
  apps,
  live,
  action,
  connected,
  pending,
  applying,
  disabled,
  onApplyAll,
  onFilter,
}: {
  status: NangoStatus | null;
  apps: number;
  live: number;
  action: number;
  connected: number;
  pending: number;
  applying: boolean;
  disabled: boolean;
  onApplyAll: () => void;
  onFilter: (f: Filter) => void;
}) => {
  if (!status) return <div className="h-48 animate-pulse rounded-xl bg-surface-2" />;
  const online = status.configured && status.reachable;
  const headline = !status.configured ? 'Nango is not set up on the server' : status.reachable ? 'Nango is running' : 'Nango is not responding';
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className={cx('grid size-11 place-items-center rounded-xl', online ? 'bg-good-soft text-good-ink' : 'bg-bad-soft text-bad-ink')}>
            {online ? <Server size={20} /> : <XCircle size={20} />}
          </span>
          <div>
            <div className="flex items-center gap-2 text-[15px] font-semibold text-fg">
              <span className={cx('size-2 rounded-full', online ? 'bg-good' : 'bg-bad')} />
              {headline}
            </div>
            <div className="mt-0.5 text-[13px] text-fg-muted">
              {status.selfHosted ? 'Self-hosted' : 'Nango Cloud'} · <span className="font-mono text-xs">{status.host}</span>
              {online && status.latencyMs != null && <> · answered in {status.latencyMs} ms</>}
            </div>
          </div>
        </div>
        {online &&
          (pending > 0 ? (
            <div className="flex flex-col items-end gap-1">
              <Button variant="primary" icon={<Wand2 size={15} />} loading={applying} disabled={disabled} onClick={onApplyAll}>
                Set up everything from .env ({pending})
              </Button>
              <span className="text-xs text-fg-subtle">Adds missing apps and applies newer keys</span>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[13px] text-good-ink">
              <CheckCircle2 size={15} /> Everything in the .env is applied
            </span>
          ))}
      </div>

      {!status.configured && (
        <div className="mt-4">
          <Notice tone="bad">NANGO_SECRET_KEY is not set in the backend .env, so customers cannot connect any app. Add it (and NANGO_HOST for a self-hosted Nango), then restart the server.</Notice>
        </div>
      )}
      {status.configured && !status.reachable && (
        <div className="mt-4">
          <Notice tone="bad">
            Nango did not answer ({status.error ?? 'unknown error'}). Customers cannot connect or sync until it is back. Check the Nango server at <span className="font-mono">{status.host}</span>.
          </Notice>
        </div>
      )}
      {online && !status.webhooksConfigured && (
        <div className="mt-4">
          <Notice tone="warn">NANGO_WEBHOOK_SIGNING_KEY is not set, so Nango’s webhooks are refused. A customer revoking access is only noticed at the next sync.</Notice>
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <Tile value={`${live}/${apps}`} label="Apps live" hint="Customers can connect these" tone="good" icon={<CheckCircle2 size={18} />} onClick={() => onFilter('live')} />
        <Tile
          value={action}
          label="Need action"
          hint={action ? 'Not set up, or something to fix' : 'Nothing to do'}
          tone={action ? 'warn' : 'neutral'}
          icon={action ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
          onClick={() => onFilter('action')}
        />
        <Tile value={num(connected)} label="Customer accounts" hint="Connected through Nango right now" tone="neutral" icon={<Users size={18} />} />
      </div>
    </Card>
  );
};

/* ------------------------------------------------------------ app row */

const AppRow = ({app, applying, disabled, onOpen, onApply}: {app: AppView; applying: boolean; disabled: boolean; onOpen: () => void; onApply: () => void}) => {
  const {row, health} = app;
  const quick = row.action === 'create' ? 'Add' : row.action === 'update' ? 'Apply' : null;
  return (
    <li
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onOpen();
      }}
      className="group flex cursor-pointer items-center gap-4 px-5 py-3.5 transition-colors outline-none hover:bg-surface-2 focus-visible:bg-surface-2"
    >
      <Logo url={row.logoUrl} name={row.displayName} size={38} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-fg">{row.displayName}</div>
        <div className="truncate text-[13px] text-fg-muted">{app.explain}</div>
      </div>
      <div className="hidden w-40 shrink-0 text-xs text-fg-muted lg:block">
        <div className="flex items-center gap-1.5">
          {app.keysFrom.startsWith('.env') ? <FileKey2 size={12} className="shrink-0 text-fg-subtle" /> : <CircleDashed size={12} className="shrink-0 text-fg-subtle" />}
          <span className="truncate">{app.keysFrom}</span>
        </div>
      </div>
      <div className="hidden w-24 shrink-0 text-right text-xs text-fg-muted md:block">{row.nango.liveConnections ? plural(row.nango.liveConnections, 'account') : '—'}</div>
      <div className="hidden w-40 shrink-0 text-right sm:block">
        <StatusPill tone={HEALTH_TONE[health]}>{app.label}</StatusPill>
      </div>
      <div className="flex w-20 shrink-0 justify-end">
        {quick ? (
          <Button
            size="sm"
            variant="primary"
            loading={applying}
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onApply();
            }}
          >
            {quick}
          </Button>
        ) : (
          <ChevronRight size={18} className="text-fg-subtle transition-transform group-hover:translate-x-0.5" />
        )}
      </div>
    </li>
  );
};

/* -------------------------------------------------- connection details */

const ConnectionDetails = ({status, setup}: {status: NangoStatus; setup: EnvSetup | null}) => {
  const toast = useToast();
  const snippet = setup ? envSnippet(setup.rows) : '';
  return (
    <div className="space-y-5 border-t border-line p-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <CopyField title="OAuth redirect URL" value={status.oauthCallbackUrl} hint="Register it in every provider’s OAuth app." />
        {status.webhookUrl ? (
          <CopyField title="Webhook URL for Nango" value={status.webhookUrl} hint="Nango → Environment Settings → Webhooks." />
        ) : (
          <Notice tone="warn">PUBLIC_API_URL is not set in the backend .env, so there is no webhook URL to give Nango.</Notice>
        )}
        <CopyField title="Nango server" value={status.host} hint={status.selfHosted ? 'Our self-hosted Nango (NANGO_HOST).' : 'Nango Cloud.'} />
        <CopyField title="Connect window" value={status.connectUiUrl} hint="Where customers’ connect pop-up opens (NANGO_CONNECT_UI_URL)." />
      </div>
      {setup && (
        <p className="text-xs text-fg-subtle">
          {setup.envFile.found
            ? `The backend .env was read ${setup.envFile.readAt ? timeAgo(setup.envFile.readAt) : 'at startup'} and is read again whenever it changes.`
            : 'The server has no .env file: OAuth keys come from its environment variables.'}
        </p>
      )}
      {snippet && (
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-fg-muted">Lines still missing from the .env</span>
            <Button
              size="sm"
              onClick={() =>
                void navigator.clipboard.writeText(snippet).then(
                  () => toast('Copied. Paste into the backend .env and fill in the values.'),
                  () => toast('Could not copy', 'bad'),
                )
              }
            >
              Copy all
            </Button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs leading-5 text-fg-body">{snippet}</pre>
        </div>
      )}
    </div>
  );
};

/* -------------------------------------------------------------- catalog */

/** Nango's catalog, searched as you type. */
const CatalogSearch = ({onPick}: {onPick: (e: CatalogEntry) => void}) => {
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<CatalogEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const t = window.setTimeout(
      () => {
        setSearching(true);
        nangoApi
          .catalog(search, 30)
          .then(
            (r) => {
              if (!live) return;
              setResults(r);
              setError(null);
            },
            (e) => live && setError(errorText(e)),
          )
          .finally(() => live && setSearching(false));
      },
      search.trim() ? SEARCH_DEBOUNCE_MS : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [search]);

  return (
    <div className="space-y-3">
      <Input
        autoFocus
        icon={<Search size={15} />}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search, e.g. pipedrive, salesforce, zoho"
        aria-label="Search Nango's catalog"
      />
      <p className="text-xs text-fg-subtle">Apps RealtyVA imports from are listed first. Those are easier to set up from the main list.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      {!results && !error && (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg bg-surface-2" />
          ))}
        </div>
      )}
      {results && results.length === 0 && !searching && <p className="py-6 text-center text-sm text-fg-subtle">Nango has no provider matching “{search.trim()}”.</p>}
      {results && results.length > 0 && (
        <ul className={cx('divide-y divide-line rounded-lg border border-line', searching && 'opacity-60')}>
          {results.map((r) => (
            <li key={r.provider} className="flex items-center gap-3 px-3 py-2.5">
              <Logo url={r.logoUrl} name={r.displayName} size={32} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-fg">{r.displayName}</div>
                <div className="mt-0.5 flex flex-wrap gap-1">
                  {r.supported && <Badge tone="good">RealtyVA imports it</Badge>}
                  {r.configuredKeys.length > 0 && <Badge tone="info">Already added</Badge>}
                  {r.envCredentials && (
                    <Badge tone="good">
                      <FileKey2 size={11} /> Keys in .env
                    </Badge>
                  )}
                </div>
              </div>
              <Button size="sm" variant={r.configuredKeys.length ? 'secondary' : 'primary'} icon={<Plus size={14} />} onClick={() => onPick(r)}>
                {r.configuredKeys.length ? 'Add another' : 'Add'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
