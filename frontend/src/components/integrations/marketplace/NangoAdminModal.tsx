import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, Copy, ExternalLink, FileKey2, KeyRound, Pencil, Plus, Search, Server, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import {
  nangoAdminApi,
  type CatalogEntry,
  type CredentialInput,
  type CredentialKind,
  type ManagedIntegration,
  type ManagedIntegrationDetail,
} from '../../../utils/nangoAdminApi';
import { Button } from '../../common/Button';
import { SheetModal } from '../../common/SheetModal';
import { Notice } from '../../calendar/shared/ui';

const SEARCH_DEBOUNCE_MS = 300;
const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

const input =
  'w-full min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500 disabled:opacity-60';
const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';

type Screen =
  | { kind: 'home' }
  | { kind: 'add'; entry: CatalogEntry }
  | { kind: 'edit'; uniqueKey: string }
  | { kind: 'delete'; integration: ManagedIntegration };

const Logo: React.FC<{ url: string | null; name: string }> = ({ url, name }) =>
  url ? (
    <img src={url} alt="" className="w-8 h-8 rounded-lg bg-white/5 object-contain p-1 shrink-0" loading="lazy" />
  ) : (
    <span className="w-8 h-8 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold flex items-center justify-center shrink-0">{name.slice(0, 1).toUpperCase()}</span>
  );

const Badge: React.FC<{ tone?: 'brand' | 'muted' | 'warn'; children: React.ReactNode }> = ({ tone = 'muted', children }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-semibold ${
      tone === 'brand'
        ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
        : tone === 'warn'
          ? 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
          : 'bg-slate-800 text-slate-400 border border-slate-700'
    }`}
  >
    {children}
  </span>
);

const CopyField: React.FC<{ title: string; value: string; hint?: string }> = ({ title, value, hint }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy. Select the text and copy it by hand.');
    }
  };
  return (
    <div>
      <div className={label}>{title}</div>
      <div className="flex gap-2">
        <input readOnly value={value} className={`${input} font-mono`} onFocus={(e) => e.target.select()} />
        <Button size="sm" variant="secondary" icon={copied ? <Check /> : <Copy />} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {hint && <div className="mt-1 text-2xs text-slate-500">{hint}</div>}
    </div>
  );
};

/** "a, b\nc" -> one scope per line, for the text area. */
const scopesText = (scopes: string[]) => scopes.join('\n');
const parseScopes = (text: string) => [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

/** Mirrors clientIdProblem in nango-admin.service.ts (the server checks again). */
const clientIdProblem = (clientId: string | undefined, google: boolean): string | null => {
  const id = (clientId ?? '').trim();
  if (!id) return null;
  if (id.includes('@')) return 'This looks like an email address. Paste the OAuth client ID from the provider’s developer console.';
  if (/\s/.test(id)) return 'The client ID contains spaces.';
  if (google && !/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) return 'A Google OAuth client ID ends in .apps.googleusercontent.com.';
  return null;
};

/** Required scopes not in the text area; a broader Google scope covers its ".readonly" form. */
const missingScopes = (required: string[], text: string) => {
  const have = new Set(parseScopes(text));
  return required.filter((s) => !have.has(s) && !(s.endsWith('.readonly') && have.has(s.slice(0, -'.readonly'.length))));
};

/** What a Google provider needs in Google Cloud before customers can sign in. */
const GoogleChecklist: React.FC<{ name: string; callbackUrl: string }> = ({ name, callbackUrl }) => (
  <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-3 text-2xs text-sky-100/90 space-y-1">
    <div className="font-semibold text-sky-100">Google Cloud setup for {name}</div>
    <ol className="list-decimal pl-4 space-y-0.5">
      <li>
        APIs &amp; Services → Library: <b>enable the {name.replace(/^Google\s*/i, 'Google ')} API</b> on the project.
      </li>
      <li>OAuth consent screen: fill it in; while it is in Testing, add every Google account that will connect as a test user.</li>
      <li>
        Credentials → Create credentials → OAuth client ID → <b>Web application</b>. Authorized redirect URI: <span className="font-mono break-all">{callbackUrl}</span>
      </li>
      <li>
        Paste that client’s <b>Client ID</b> (ends in <span className="font-mono">.apps.googleusercontent.com</span>) and <b>Client secret</b> (starts with{' '}
        <span className="font-mono">GOCSPX-</span>) below — not your email or Google password.
      </li>
    </ol>
  </div>
);

/**
 * The credential fields a provider's auth mode takes. On edit, a blank secret
 * keeps the stored one (the server never sends it back).
 */
const CredentialFields: React.FC<{
  kind: CredentialKind;
  value: CredentialInput;
  onChange: (next: CredentialInput) => void;
  disabled: boolean;
  google: boolean;
  requiredScopes: string[];
  stored?: ManagedIntegrationDetail['credentials'];
}> = ({ kind, value, onChange, disabled, google, requiredScopes, stored }) => {
  const set = (k: keyof CredentialInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [k]: e.target.value });
  if (kind === 'none') {
    return (
      <Notice tone="info">
        This provider needs no app credentials here: each customer enters their own API key or login when they connect.
      </Notice>
    );
  }
  const oauth = kind === 'oauth' || kind === 'custom';
  const app = kind === 'app' || kind === 'custom';
  const idProblem = clientIdProblem(value.clientId, google);
  const scopesMissing = missingScopes(requiredScopes, value.scopes ?? '');
  return (
    <div className="space-y-3">
      {oauth && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={label}>Client ID</label>
              <input
                className={`${input} ${idProblem ? 'border-rose-500/60' : ''}`}
                value={value.clientId ?? ''}
                onChange={set('clientId')}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                placeholder={google ? '1234567890-abc….apps.googleusercontent.com' : ''}
              />
              {idProblem && <div className="mt-1 text-2xs text-rose-400">{idProblem}</div>}
            </div>
            <div>
              <label className={label}>Client secret</label>
              <input
                className={input}
                type="password"
                value={value.clientSecret ?? ''}
                onChange={set('clientSecret')}
                disabled={disabled}
                autoComplete="new-password"
                placeholder={stored?.hasClientSecret ? '•••••••• stored, leave blank to keep' : ''}
              />
            </div>
          </div>
          <div>
            <label className={label}>Scopes</label>
            <textarea
              className={`${input} font-mono min-h-[84px]`}
              value={value.scopes ?? ''}
              onChange={set('scopes')}
              disabled={disabled}
              spellCheck={false}
              placeholder="One per line (spaces or commas also work)"
            />
            {scopesMissing.length > 0 && (
              <div className="mt-1 text-2xs text-amber-300">
                EstatePulse needs these too: <span className="font-mono">{scopesMissing.join(' ')}</span>
              </div>
            )}
          </div>
        </>
      )}
      {app && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={label}>App ID</label>
              <input className={input} value={value.appId ?? ''} onChange={set('appId')} disabled={disabled} autoComplete="off" />
            </div>
            <div>
              <label className={label}>App link (public page)</label>
              <input className={input} value={value.appLink ?? ''} onChange={set('appLink')} disabled={disabled} autoComplete="off" />
            </div>
          </div>
          <div>
            <label className={label}>Private key</label>
            <textarea
              className={`${input} font-mono min-h-[84px]`}
              value={value.privateKey ?? ''}
              onChange={set('privateKey')}
              disabled={disabled}
              spellCheck={false}
              placeholder={stored?.hasPrivateKey ? '•••••••• stored, leave blank to keep' : '-----BEGIN RSA PRIVATE KEY-----'}
            />
          </div>
        </>
      )}
    </div>
  );
};

/** Where the OAuth keys come from: the server's .env, or a tip to put them there. */
const EnvHint: React.FC<{ found: boolean; vars: string[] }> = ({ found, vars }) =>
  found ? (
    <div className="flex items-start gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5 text-xs text-emerald-200">
      <FileKey2 className="w-4 h-4 shrink-0 mt-0.5" />
      <span>Client ID and secret come from the server’s .env. Nothing to paste.</span>
    </div>
  ) : vars.length ? (
    <div className="text-2xs text-slate-500">
      Tip: set <span className="font-mono text-slate-400">{vars.join(', ')}</span> in the backend .env and restart, so it is never asked again.
    </div>
  ) : null;

/** Search Nango's catalog and add one provider to our Nango environment. */
const AddForm: React.FC<{ entry: CatalogEntry; callbackUrl: string; onDone: () => void; onBack: () => void }> = ({ entry, callbackUrl, onDone, onBack }) => {
  const defaultKey = entry.configuredKeys.includes(entry.provider) ? `${entry.provider}-${entry.configuredKeys.length + 1}` : entry.provider;
  const [uniqueKey, setUniqueKey] = useState(defaultKey);
  const [displayName, setDisplayName] = useState(entry.displayName);
  const [creds, setCreds] = useState<CredentialInput>({ scopes: scopesText(entry.suggestedScopes) });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const needsOauth = entry.credentialKind === 'oauth' || entry.credentialKind === 'custom';
  const needsApp = entry.credentialKind === 'app' || entry.credentialKind === 'custom';
  // OAuth keys in the .env: one click, with the details folded away.
  const fromEnv = entry.credentialKind === 'oauth' && entry.envCredentials;
  const [advanced, setAdvanced] = useState(!fromEnv);
  const keyOk = KEY_PATTERN.test(uniqueKey);
  const typedOauth = Boolean(creds.clientId?.trim() && creds.clientSecret?.trim() && !clientIdProblem(creds.clientId, entry.google));
  const canSave =
    keyOk &&
    !saving &&
    (!needsOauth || fromEnv || typedOauth) &&
    (!needsApp || Boolean(creds.appId?.trim() && creds.appLink?.trim() && creds.privateKey?.trim()));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // Blank client ID / secret: the server fills them from its .env.
      const body = fromEnv && !creds.clientId?.trim() && !creds.clientSecret?.trim() ? { scopes: creds.scopes } : creds;
      await nangoAdminApi.create({ provider: entry.provider, uniqueKey, displayName: displayName.trim() || undefined, ...body });
      toast.success(`${entry.displayName} added to Nango.`);
      onDone();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Logo url={entry.logoUrl} name={entry.displayName} />
        <div className="min-w-0">
          <div className="text-sm font-bold text-white truncate">{entry.displayName}</div>
          <div className="flex flex-wrap gap-1 mt-0.5">
            <Badge>{entry.authMode ?? 'unknown auth'}</Badge>
            {entry.supported ? <Badge tone="brand">Supported by EstatePulse</Badge> : <Badge tone="warn">Not supported yet: customers cannot connect it</Badge>}
          </div>
        </div>
        {entry.docsUrl && (
          <a href={entry.docsUrl} target="_blank" rel="noreferrer" className="ml-auto text-2xs text-slate-400 hover:text-white inline-flex items-center gap-1">
            Nango guide <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {needsOauth && entry.credentialKind === 'oauth' && <EnvHint found={fromEnv} vars={entry.envVars} />}

      {fromEnv && (
        <button
          type="button"
          onClick={() => setAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-2xs font-semibold text-slate-400 hover:text-white cursor-pointer"
        >
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${advanced ? 'rotate-180' : ''}`} /> Advanced
        </button>
      )}

      {advanced && (
        <div className="space-y-4">
      {needsOauth && entry.google && <GoogleChecklist name={entry.displayName} callbackUrl={callbackUrl} />}
      {needsOauth && (
        <CopyField
          title="Redirect / callback URL"
          value={callbackUrl}
          hint={`Add this as an authorized redirect URL in the ${entry.displayName} OAuth app, then paste that app's client ID and secret below.`}
        />
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label}>Integration key</label>
          <input className={`${input} font-mono`} value={uniqueKey} onChange={(e) => setUniqueKey(e.target.value.trim())} disabled={saving} spellCheck={false} />
          <div className={`mt-1 text-2xs ${keyOk ? 'text-slate-500' : 'text-rose-400'}`}>
            {keyOk ? 'Cannot be changed later. Keep it equal to the provider name unless you need two.' : 'Letters, digits, dots, dashes and underscores only.'}
          </div>
        </div>
        <div>
          <label className={label}>Display name</label>
          <input className={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={saving} />
        </div>
      </div>

      <CredentialFields
        kind={entry.credentialKind}
        value={creds}
        onChange={setCreds}
        disabled={saving}
        google={entry.google}
        requiredScopes={entry.supported ? entry.suggestedScopes : []}
      />
      {entry.supported && entry.suggestedScopes.length > 0 && needsOauth && (
        <div className="text-2xs text-slate-500">Scopes are pre-filled with what EstatePulse needs for {entry.displayName}. Removing one can break the import.</div>
      )}

        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={onBack} disabled={saving}>
          Back
        </Button>
        <Button size="sm" icon={<Plus />} onClick={() => void save()} disabled={!canSave} loading={saving}>
          Add to Nango
        </Button>
      </div>
    </div>
  );
};

/** Change an integration's display name, client ID, secret or scopes. */
const EditForm: React.FC<{ uniqueKey: string; onDone: () => void; onBack: () => void }> = ({ uniqueKey, onDone, onBack }) => {
  const [detail, setDetail] = useState<ManagedIntegrationDetail | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [creds, setCreds] = useState<CredentialInput>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    nangoAdminApi
      .detail(uniqueKey)
      .then((d) => {
        if (!live) return;
        setDetail(d);
        setDisplayName(d.displayName);
        setCreds({
          clientId: d.credentials?.clientId ?? '',
          scopes: scopesText(d.credentials?.scopes ?? []),
          appId: d.credentials?.appId ?? '',
          appLink: d.credentials?.appLink ?? '',
        });
      })
      .catch((e) => live && setError(messageFor(e)));
    return () => {
      live = false;
    };
  }, [uniqueKey]);

  const save = async () => {
    if (!detail) return;
    setSaving(true);
    setError(null);
    try {
      const body: CredentialInput & { displayName?: string } = {};
      if (displayName.trim() !== detail.displayName) body.displayName = displayName.trim();
      if (detail.credentialKind !== 'none') {
        if ((creds.clientId ?? '') !== (detail.credentials?.clientId ?? '')) body.clientId = creds.clientId;
        if (creds.clientSecret) body.clientSecret = creds.clientSecret;
        if ((creds.scopes ?? '') !== scopesText(detail.credentials?.scopes ?? [])) body.scopes = creds.scopes ?? '';
        if ((creds.appId ?? '') !== (detail.credentials?.appId ?? '')) body.appId = creds.appId;
        if ((creds.appLink ?? '') !== (detail.credentials?.appLink ?? '')) body.appLink = creds.appLink;
        if (creds.privateKey) body.privateKey = creds.privateKey;
      }
      if (!Object.keys(body).length) {
        setError('Nothing changed.');
        return;
      }
      await nangoAdminApi.update(uniqueKey, body);
      toast.success('Saved in Nango.');
      onDone();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const applyEnv = async () => {
    setSaving(true);
    setError(null);
    try {
      await nangoAdminApi.update(uniqueKey, { fromEnv: true });
      toast.success('Keys from .env saved in Nango.');
      onDone();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  if (!detail) {
    return error ? (
      <div className="space-y-3">
        <Notice tone="error">{error}</Notice>
        <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={onBack}>
          Back
        </Button>
      </div>
    ) : (
      <div className="text-xs text-slate-500">Loading…</div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Logo url={detail.logoUrl} name={detail.displayName} />
        <div className="min-w-0">
          <div className="text-sm font-bold text-white truncate">{detail.displayName}</div>
          <div className="text-2xs text-slate-500 font-mono">{detail.uniqueKey}</div>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {detail.credentialProblem && (
        <Notice tone="error">
          Customers cannot connect until this is fixed: {detail.credentialProblem} Enter the correct client ID and client secret below.
        </Notice>
      )}
      {detail.missingFields.length > 0 && <Notice tone="warning">Nango still needs: {detail.missingFields.join(', ')}.</Notice>}
      {detail.credentialKind === 'oauth' &&
        (detail.envCredentials ? (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs ${
              detail.envDiffers || detail.credentialProblem ? 'border-amber-500/30 bg-amber-500/5 text-amber-200' : 'border-emerald-500/25 bg-emerald-500/5 text-emerald-200'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <FileKey2 className="w-4 h-4 shrink-0" />
              {detail.envDiffers ? 'The .env has different keys than Nango. They replace these on the next restart.' : 'Keys are managed in the server’s .env (it wins on restart).'}
            </span>
            <Button size="sm" variant={detail.envDiffers || detail.credentialProblem ? 'primary' : 'secondary'} icon={<FileKey2 />} onClick={() => void applyEnv()} loading={saving}>
              Use .env keys
            </Button>
          </div>
        ) : (
          <EnvHint found={false} vars={detail.envVars} />
        ))}
      {detail.liveConnections > 0 && (
        <Notice tone="info">
          {detail.liveConnections} account{detail.liveConnections === 1 ? ' is' : 's are'} connected through it. A new client ID or fewer scopes can make them reconnect.
        </Notice>
      )}

      {(detail.credentialKind === 'oauth' || detail.credentialKind === 'custom') && detail.google && (
        <GoogleChecklist name={detail.displayName} callbackUrl={detail.oauthCallbackUrl} />
      )}
      {(detail.credentialKind === 'oauth' || detail.credentialKind === 'custom') && <CopyField title="Redirect / callback URL" value={detail.oauthCallbackUrl} />}
      {detail.webhookUrl && <CopyField title="Provider webhook URL" value={detail.webhookUrl} hint="Only needed if this provider sends webhooks to Nango." />}

      <div>
        <label className={label}>Display name</label>
        <input className={input} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={saving} />
      </div>

      <CredentialFields
        kind={detail.credentialKind}
        value={creds}
        onChange={setCreds}
        disabled={saving}
        google={detail.google}
        requiredScopes={detail.requiredScopes}
        stored={detail.credentials}
      />
      {detail.requiredScopes.length > 0 && (
        <div className="text-2xs text-slate-500">
          EstatePulse needs: <span className="font-mono">{detail.requiredScopes.join(' ')}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={onBack} disabled={saving}>
          Back
        </Button>
        <Button size="sm" icon={<Check />} onClick={() => void save()} loading={saving}>
          Save
        </Button>
      </div>
    </div>
  );
};

/** Delete, confirmed by typing the key. A key in use needs a second, explicit confirmation. */
const DeleteForm: React.FC<{ integration: ManagedIntegration; onDone: () => void; onBack: () => void }> = ({ integration, onDone, onBack }) => {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inUse = integration.liveConnections > 0;

  const remove = async () => {
    setDeleting(true);
    setError(null);
    try {
      const res = await nangoAdminApi.remove(integration.uniqueKey, inUse);
      toast.success(
        res.connectionsAffected
          ? `${integration.displayName} deleted. ${res.connectionsAffected} connected account${res.connectionsAffected === 1 ? ' was' : 's were'} disconnected.`
          : `${integration.displayName} deleted from Nango.`,
      );
      onDone();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Logo url={integration.logoUrl} name={integration.displayName} />
        <div>
          <div className="text-sm font-bold text-white">Delete {integration.displayName}?</div>
          <div className="text-2xs text-slate-500 font-mono">{integration.uniqueKey}</div>
        </div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <Notice tone={inUse ? 'error' : 'warning'}>
        {inUse
          ? `${integration.liveConnections} account${integration.liveConnections === 1 ? ' is' : 's are'} connected through this integration across your customers. Deleting it removes those connections in Nango and disconnects them in EstatePulse (imported leads stay). This cannot be undone.`
          : 'The integration and its app credentials are removed from Nango. Customers can no longer connect this provider until it is added again.'}
      </Notice>
      <div>
        <label className={label}>
          Type <span className="font-mono normal-case text-slate-300">{integration.uniqueKey}</span> to confirm
        </label>
        <input className={`${input} font-mono`} value={typed} onChange={(e) => setTyped(e.target.value)} disabled={deleting} spellCheck={false} autoComplete="off" />
      </div>
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" icon={<ArrowLeft />} onClick={onBack} disabled={deleting}>
          Cancel
        </Button>
        <Button variant="danger" size="sm" icon={<Trash2 />} onClick={() => void remove()} disabled={typed !== integration.uniqueKey} loading={deleting}>
          Delete from Nango
        </Button>
      </div>
    </div>
  );
};

/**
 * Manage the integrations of our Nango environment without opening the Nango
 * dashboard: search the catalog, add one with its OAuth app credentials, edit
 * or delete one. Platform operators only (the server enforces it).
 */
export const NangoAdminModal: React.FC<{
  callbackUrl: string;
  /** Opens straight on the "add" form for this Nango provider (from a card's Set up). */
  initialProvider?: string | null;
  onClose: () => void;
  onChanged: () => void;
}> = ({ callbackUrl, initialProvider, onClose, onChanged }) => {
  const [screen, setScreen] = useState<Screen>({ kind: 'home' });
  const [integrations, setIntegrations] = useState<ManagedIntegration[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<CatalogEntry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setListError(null);
    try {
      setIntegrations(await nangoAdminApi.list());
    } catch (e) {
      setListError(messageFor(e));
      setIntegrations([]);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!initialProvider) return;
    let live = true;
    nangoAdminApi
      .catalog(initialProvider)
      .then((r) => {
        const entry = r.find((e) => e.provider === initialProvider);
        if (!live) return;
        if (entry) setScreen({ kind: 'add', entry });
        else setSearch(initialProvider);
      })
      .catch(() => live && setSearch(initialProvider));
    return () => {
      live = false;
    };
  }, [initialProvider]);

  useEffect(() => {
    if (screen.kind !== 'home') return;
    const q = search.trim();
    if (!q) {
      setResults(null);
      setSearchError(null);
      return;
    }
    let live = true;
    const t = window.setTimeout(() => {
      setSearching(true);
      nangoAdminApi
        .catalog(q)
        .then((r) => {
          if (!live) return;
          setResults(r);
          setSearchError(null);
        })
        .catch((e) => live && setSearchError(messageFor(e)))
        .finally(() => live && setSearching(false));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // A refreshed list changes `configuredKeys`, so search again after an add or delete.
  }, [search, screen.kind, integrations]);

  const done = () => {
    setScreen({ kind: 'home' });
    void loadList();
    onChanged();
  };

  return (
    <SheetModal title="Manage Nango" subtitle="Add, edit or remove integrations." icon={<Server className="w-4 h-4" />} wide onClose={onClose}>
      {screen.kind === 'add' && <AddForm entry={screen.entry} callbackUrl={callbackUrl} onDone={done} onBack={() => setScreen({ kind: 'home' })} />}
      {screen.kind === 'edit' && <EditForm uniqueKey={screen.uniqueKey} onDone={done} onBack={() => setScreen({ kind: 'home' })} />}
      {screen.kind === 'delete' && <DeleteForm integration={screen.integration} onDone={done} onBack={() => setScreen({ kind: 'home' })} />}

      {screen.kind === 'home' && (
        <div className="space-y-6">
          <section className="space-y-2">
            <div className="text-xs font-bold text-white">Add from Nango’s catalog</div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                autoFocus
                className={`${input} pl-8`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search a provider, e.g. google sheet, hubspot, typeform"
                aria-label="Search Nango's catalog"
              />
            </div>
            {searchError && <Notice tone="error">{searchError}</Notice>}
            {searching && !results && <div className="text-2xs text-slate-500">Searching…</div>}
            {results && results.length === 0 && !searching && <div className="text-2xs text-slate-500">Nango has no provider matching “{search.trim()}”.</div>}
            {results && results.length > 0 && (
              <ul className={`divide-y divide-slate-800 rounded-xl border border-slate-800 max-h-80 overflow-y-auto ${searching ? 'opacity-60' : ''}`}>
                {results.map((r) => (
                  <li key={r.provider} className="flex items-center gap-3 px-3 py-2">
                    <Logo url={r.logoUrl} name={r.displayName} />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white truncate">{r.displayName}</div>
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        <Badge>{r.provider}</Badge>
                        {r.authMode && <Badge>{r.authMode}</Badge>}
                        {r.supported && <Badge tone="brand">Supported</Badge>}
                        {r.configuredKeys.length > 0 && <Badge tone="brand">Added</Badge>}
                        {r.envCredentials && (
                          <Badge tone="brand">
                            <FileKey2 className="w-3 h-3" /> .env
                          </Badge>
                        )}
                      </div>
                    </div>
                    <Button size="sm" variant={r.configuredKeys.length ? 'secondary' : 'primary'} icon={<Plus />} onClick={() => setScreen({ kind: 'add', entry: r })}>
                      {r.configuredKeys.length ? 'Add another' : 'Add'}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold text-white">In your Nango environment</div>
              {integrations && <span className="text-2xs text-slate-500">{integrations.length} integration{integrations.length === 1 ? '' : 's'}</span>}
            </div>
            {listError && <Notice tone="error">{listError}</Notice>}
            {!integrations && <div className="text-2xs text-slate-500">Loading…</div>}
            {integrations && integrations.length === 0 && !listError && (
              <div className="text-2xs text-slate-500">No integrations yet. Search the catalog above to add one.</div>
            )}
            {integrations && integrations.length > 0 && (
              <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800">
                {integrations.map((i) => (
                  <li key={i.uniqueKey} className="flex flex-col sm:flex-row sm:items-center gap-3 px-3 py-2.5">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <Logo url={i.logoUrl} name={i.displayName} />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{i.displayName}</div>
                        <div className="flex flex-wrap items-center gap-1 mt-0.5">
                          <Badge>
                            <KeyRound className="w-3 h-3" /> {i.uniqueKey}
                          </Badge>
                          {i.supported ? <Badge tone="brand">Supported</Badge> : <Badge>Not supported by EstatePulse</Badge>}
                          {i.envCredentials && (
                            <Badge tone={i.envDiffers ? 'warn' : 'brand'}>
                              <FileKey2 className="w-3 h-3" /> {i.envDiffers ? '.env differs' : '.env'}
                            </Badge>
                          )}
                          {i.credentialProblem && (
                            <Badge tone="warn">
                              <AlertTriangle className="w-3 h-3" /> Invalid client ID: customers cannot connect
                            </Badge>
                          )}
                          {i.missingScopes.length > 0 && (
                            <Badge tone="warn">
                              <AlertTriangle className="w-3 h-3" /> Missing scopes
                            </Badge>
                          )}
                          {i.missingFields.length > 0 && (
                            <Badge tone="warn">
                              <AlertTriangle className="w-3 h-3" /> Needs {i.missingFields.join(', ')}
                            </Badge>
                          )}
                          <Badge>
                            {i.liveConnections} connected account{i.liveConnections === 1 ? '' : 's'}
                          </Badge>
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2 self-end sm:self-auto">
                      <Button size="sm" variant="secondary" icon={<Pencil />} onClick={() => setScreen({ kind: 'edit', uniqueKey: i.uniqueKey })}>
                        Edit
                      </Button>
                      <Button size="sm" variant="danger-soft" icon={<Trash2 />} onClick={() => setScreen({ kind: 'delete', integration: i })}>
                        Delete
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </SheetModal>
  );
};
