import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleDashed, Loader2, Lock, Settings2, Unplug } from 'lucide-react';
import type {
  ConnectionStatus,
  IntegrationConnection,
  MarketplaceProvider,
  SyncRun,
} from '../../../utils/integrationsApi';
import { isSyncActive } from '../../../utils/integrationsApi';
import { formatDate } from '../../../lib/datetime';

/**
 * The provider's logo from Nango's catalog, on the card itself: no tile behind
 * it, so it sits the same on the light and the dark theme (a bg-white tile
 * turns near-black on the light theme). When there is none (catalog
 * unreachable) or it fails to load, its initials — never a guessed image.
 */
export const ProviderLogo: React.FC<{ name: string; logoUrl: string | null; size?: 'sm' | 'md' | 'lg' }> = ({
  name,
  logoUrl,
  size = 'md',
}) => {
  const [failed, setFailed] = useState(false);
  const box = { sm: 'w-8 h-8 rounded-lg', md: 'w-10 h-10 rounded-xl', lg: 'w-14 h-14 rounded-2xl' }[size];
  const img = { sm: 'w-7 h-7', md: 'w-9 h-9', lg: 'w-12 h-12' }[size];
  const showImage = Boolean(logoUrl) && !failed;
  const initials = name
    .split(/[\s.-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return (
    <span className={`${box} shrink-0 flex items-center justify-center ${showImage ? '' : 'border border-slate-700/60'}`}>
      {showImage ? (
        <img
          src={logoUrl ?? undefined}
          alt=""
          className={`${img} object-contain`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-xs font-bold text-slate-300" aria-hidden>
          {initials || '?'}
        </span>
      )}
    </span>
  );
};

type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info' | 'brand';

const TONES: Record<Tone, string> = {
  success: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  warning: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  danger: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  neutral: 'bg-slate-800/80 text-slate-400 border-slate-700',
  info: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
  brand: 'bg-brand-500/10 text-brand-300 border-brand-500/25',
};

export const Badge: React.FC<{ tone: Tone; icon?: React.ReactNode; children: React.ReactNode; title?: string }> = ({
  tone,
  icon,
  children,
  title,
}) => (
  <span
    title={title}
    className={`inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap ${TONES[tone]}`}
  >
    {icon}
    {children}
  </span>
);

const ico = 'w-3 h-3';

/** The card's one status: what the organization has, else whether it can be connected. */
export const ProviderStatusBadge: React.FC<{ provider: MarketplaceProvider }> = ({ provider }) => {
  if (provider.connectionSummary === 'attention') {
    return (
      <Badge tone="warning" icon={<AlertTriangle className={ico} />}>
        Needs attention
      </Badge>
    );
  }
  if (provider.connectionCount > 0) {
    return (
      <Badge tone="success" icon={<CheckCircle2 className={ico} />}>
        {provider.connectionCount === 1 ? 'Connected' : `${provider.connectionCount} accounts`}
      </Badge>
    );
  }
  if (provider.readiness === 'ready') {
    return (
      <Badge tone="brand" icon={<CircleDashed className={ico} />}>
        Ready
      </Badge>
    );
  }
  if (provider.readiness === 'configuration_required') {
    return (
      <Badge tone="neutral" icon={<Settings2 className={ico} />} title={provider.readinessMessage ?? undefined}>
        Not set up
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" icon={<Lock className={ico} />} title={provider.readinessMessage ?? undefined}>
      Not yet supported
    </Badge>
  );
};

const CONNECTION_LABEL: Record<ConnectionStatus, { tone: Tone; label: string }> = {
  connected: { tone: 'success', label: 'Connected' },
  reauth_required: { tone: 'warning', label: 'Reauthorization required' },
  error: { tone: 'danger', label: 'Error' },
  disconnected: { tone: 'neutral', label: 'Disconnected' },
};

/** One account's state, with an active sync taking precedence over "Connected". */
export const ConnectionStatusBadge: React.FC<{ connection: IntegrationConnection }> = ({ connection }) => {
  if (connection.status === 'connected' && isSyncActive(connection.latestRun)) {
    return (
      <Badge tone="info" icon={<Loader2 className={`${ico} animate-spin`} />}>
        {connection.latestRun?.status === 'queued' ? 'Sync queued' : 'Syncing'}
      </Badge>
    );
  }
  if (connection.status === 'connected' && connection.setup && !connection.setup.complete) {
    return (
      <Badge tone="warning" icon={<Settings2 className={ico} />}>
        Setup needed
      </Badge>
    );
  }
  const { tone, label } = CONNECTION_LABEL[connection.status];
  const icon =
    connection.status === 'connected' ? (
      <CheckCircle2 className={ico} />
    ) : connection.status === 'disconnected' ? (
      <Unplug className={ico} />
    ) : (
      <AlertTriangle className={ico} />
    );
  return (
    <Badge tone={tone} icon={icon}>
      {label}
    </Badge>
  );
};

/** "3 new, 12 unchanged" — the parts of a finished run worth saying. */
export function describeRun(run: SyncRun): string {
  const s = run.stats;
  const parts = [
    s.created && `${s.created} new`,
    s.attached && `${s.attached} matched existing`,
    s.unchanged && `${s.unchanged} unchanged`,
    s.skipped && `${s.skipped} without contact details`,
    s.failed && `${s.failed} failed`,
  ].filter(Boolean);
  if (!parts.length) return s.fetched ? `${s.fetched} read, nothing new` : 'No records found';
  return `${parts.join(', ')}${s.truncated ? ' (stopped at the per-sync limit)' : ''}`;
}

export function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} d ago`;
  return formatDate(iso);
}

const DOT: Record<'success' | 'warning' | 'neutral' | 'brand' | 'info', string> = {
  success: 'bg-emerald-400',
  warning: 'bg-amber-400',
  neutral: 'bg-slate-500',
  brand: 'bg-brand-400',
  info: 'bg-sky-400',
};

/**
 * One compact tile of the Integrations grid (Nango-style list): logo, name,
 * one short status line and one action. The whole tile opens the details;
 * longer copy lives there, not here.
 */
export const IntegrationTile: React.FC<{
  logo: React.ReactNode;
  name: string;
  /** One short line under the name. */
  line: string;
  /** Colours the dot before the line and the tile's border. */
  tone: keyof typeof DOT;
  /** Hover text for the line (the readiness reason...). */
  lineTitle?: string;
  action?: React.ReactNode;
  dashed?: boolean;
  onOpen?: () => void;
  openLabel?: string;
}> = ({ logo, name, line, tone, lineTitle, action, dashed, onOpen, openLabel }) => (
  <article
    className={`group relative flex items-center gap-3 rounded-xl border bg-slate-900/70 px-3.5 py-3 transition-colors hover:bg-slate-900 focus-within:border-slate-600 ${
      dashed
        ? 'border-dashed border-slate-700'
        : tone === 'warning'
          ? 'border-amber-500/30 hover:border-amber-500/50'
          : tone === 'success'
            ? 'border-emerald-500/20 hover:border-emerald-500/40'
            : 'border-slate-800 hover:border-slate-600'
    }`}
  >
    {onOpen && (
      <button
        type="button"
        onClick={onOpen}
        className="absolute inset-0 rounded-xl cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50"
        aria-label={openLabel ?? `${name} details`}
      />
    )}
    {logo}
    <div className="min-w-0 flex-1">
      {/* The whole name and status, never cut short: a long one wraps onto a second line. */}
      <h3 className="text-sm font-semibold text-white leading-snug break-words">{name}</h3>
      <p className="mt-0.5 flex items-center gap-1.5 text-2xs text-slate-400 min-w-0" title={lineTitle}>
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT[tone]}`} aria-hidden />
        <span className="min-w-0 break-words">{line}</span>
      </p>
    </div>
    {action && <div className="relative shrink-0">{action}</div>}
  </article>
);

export const IntegrationTileSkeleton: React.FC = () => (
  <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-3 animate-pulse" aria-hidden>
    <div className="w-10 h-10 rounded-xl bg-slate-800" />
    <div className="flex-1 space-y-1.5">
      <div className="h-3.5 w-24 rounded bg-slate-800" />
      <div className="h-2.5 w-16 rounded bg-slate-800/70" />
    </div>
    <div className="h-7 w-16 rounded-lg bg-slate-800" />
  </div>
);
