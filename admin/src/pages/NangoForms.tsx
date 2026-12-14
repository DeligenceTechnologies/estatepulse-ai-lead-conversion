import {AlertTriangle, Check, ChevronDown, Copy, ExternalLink, FileKey2, Info, Plus, Trash2} from 'lucide-react';
import {useEffect, useState, type ReactNode} from 'react';
import {Badge, Button, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {cx} from '@/lib/format';
import {
  clientIdProblem,
  KEY_PATTERN,
  missingScopes,
  nangoApi,
  scopesText,
  type CatalogEntry,
  type CredentialInput,
  type CredentialKind,
  type ManagedIntegration,
  type ManagedIntegrationDetail,
} from '@/lib/nango';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');

const field = 'w-full min-w-0 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500 disabled:opacity-60';
const labelCls = 'mb-1.5 block text-xs font-medium text-fg-muted';

export const Logo = ({url, name, size = 36}: {url: string | null; name: string; size?: number}) =>
  url ? (
    <img src={url} alt="" style={{width: size, height: size}} className="shrink-0 rounded-lg border border-line bg-white object-contain p-1" loading="lazy" />
  ) : (
    <span style={{width: size, height: size}} className="grid shrink-0 place-items-center rounded-lg bg-surface-3 text-sm font-bold text-fg-muted">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );

export const Notice = ({tone, children}: {tone: 'bad' | 'warn' | 'info' | 'good'; children: ReactNode}) => (
  <div
    role={tone === 'bad' ? 'alert' : 'status'}
    className={cx(
      'flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[13px]',
      tone === 'bad' && 'border-bad/30 bg-bad-soft text-bad-ink',
      tone === 'warn' && 'border-warn/30 bg-warn-soft text-warn-ink',
      tone === 'good' && 'border-good/30 bg-good-soft text-good-ink',
      tone === 'info' && 'border-line bg-surface-2 text-fg-body',
    )}
  >
    {tone === 'info' ? <Info size={15} className="mt-0.5 shrink-0" /> : tone === 'good' ? <Check size={15} className="mt-0.5 shrink-0" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0" />}
    <div className="min-w-0">{children}</div>
  </div>
);

export const CopyField = ({title, value, hint}: {title: string; value: string; hint?: ReactNode}) => {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(value).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => toast('Could not copy. Select the text and copy it by hand.', 'bad'),
    );
  return (
    <div>
      <div className={labelCls}>{title}</div>
      <div className="flex gap-2">
        <input readOnly value={value} className={cx(field, 'font-mono text-xs')} onFocus={(e) => e.target.select()} />
        <Button size="sm" icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {hint && <div className="mt-1 text-xs text-fg-subtle">{hint}</div>}
    </div>
  );
};

/** What a Google provider needs in Google Cloud before customers can sign in. */
export const GoogleChecklist = ({name, callbackUrl}: {name: string; callbackUrl: string}) => (
  <div className="rounded-lg border border-info/30 bg-info-soft p-3 text-xs leading-5 text-info-ink">
    <div className="mb-1 font-semibold">Google Cloud setup for {name}</div>
    <ol className="list-decimal space-y-0.5 pl-4">
      <li>
        APIs &amp; Services → Library: <b>enable the {name.replace(/^Google\s*/i, 'Google ')} API</b> on the project.
      </li>
      <li>OAuth consent screen: fill it in; while it is in Testing, add every Google account that will connect as a test user.</li>
      <li>
        Credentials → Create credentials → OAuth client ID → <b>Web application</b>. Authorized redirect URI: <span className="font-mono break-all">{callbackUrl}</span>
      </li>
      <li>
        Paste that client’s <b>Client ID</b> (ends in <span className="font-mono">.apps.googleusercontent.com</span>) and <b>Client secret</b> (starts with <span className="font-mono">GOCSPX-</span>)
        below.
      </li>
    </ol>
  </div>
);

/** The credential fields a provider's auth mode takes. On edit, a blank secret keeps the stored one. */
const CredentialFields = ({
  kind,
  value,
  onChange,
  disabled,
  google,
  requiredScopes,
  stored,
}: {
  kind: CredentialKind;
  value: CredentialInput;
  onChange: (next: CredentialInput) => void;
  disabled: boolean;
  google: boolean;
  requiredScopes: string[];
  stored?: ManagedIntegrationDetail['credentials'];
}) => {
  const set = (k: keyof CredentialInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({...value, [k]: e.target.value});
  if (kind === 'none') return <Notice tone="info">No app credentials needed: each customer enters their own API key or login when they connect.</Notice>;
  const oauth = kind === 'oauth' || kind === 'custom';
  const app = kind === 'app' || kind === 'custom';
  const idProblem = clientIdProblem(value.clientId, google);
  const scopesMissing = missingScopes(requiredScopes, value.scopes ?? '');
  return (
    <div className="space-y-3">
      {oauth && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>Client ID</span>
              <input
                className={cx(field, idProblem && 'border-bad/60')}
                value={value.clientId ?? ''}
                onChange={set('clientId')}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                placeholder={google ? '1234567890-abc….apps.googleusercontent.com' : ''}
              />
              {idProblem && <span className="mt-1 block text-xs text-bad-ink">{idProblem}</span>}
            </label>
            <label className="block">
              <span className={labelCls}>Client secret</span>
              <input
                className={field}
                type="password"
                value={value.clientSecret ?? ''}
                onChange={set('clientSecret')}
                disabled={disabled}
                autoComplete="new-password"
                placeholder={stored?.hasClientSecret ? '•••••••• stored, leave blank to keep' : ''}
              />
            </label>
          </div>
          <label className="block">
            <span className={labelCls}>Scopes</span>
            <textarea
              className={cx(field, 'min-h-[88px] font-mono text-xs')}
              value={value.scopes ?? ''}
              onChange={set('scopes')}
              disabled={disabled}
              spellCheck={false}
              placeholder="One per line (spaces or commas also work)"
            />
            {scopesMissing.length > 0 && (
              <span className="mt-1 block text-xs text-warn-ink">
                RealtyVA needs these too: <span className="font-mono">{scopesMissing.join(' ')}</span>
              </span>
            )}
          </label>
        </>
      )}
      {app && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>App ID</span>
              <input className={field} value={value.appId ?? ''} onChange={set('appId')} disabled={disabled} autoComplete="off" />
            </label>
            <label className="block">
              <span className={labelCls}>App link (public page)</span>
              <input className={field} value={value.appLink ?? ''} onChange={set('appLink')} disabled={disabled} autoComplete="off" />
            </label>
          </div>
          <label className="block">
            <span className={labelCls}>Private key</span>
            <textarea
              className={cx(field, 'min-h-[88px] font-mono text-xs')}
              value={value.privateKey ?? ''}
              onChange={set('privateKey')}
              disabled={disabled}
              spellCheck={false}
              placeholder={stored?.hasPrivateKey ? '•••••••• stored, leave blank to keep' : '-----BEGIN RSA PRIVATE KEY-----'}
            />
          </label>
        </>
      )}
    </div>
  );
};

/** Where the OAuth keys come from: the server's .env, or how to put them there. */
const EnvHint = ({found, vars, source, clientIdHint}: {found: boolean; vars: string[]; source?: string | null; clientIdHint?: string | null}) =>
  found ? (
    <Notice tone="good">
      Client ID and secret come from the server’s .env
      {source && (
        <>
          {' '}
          (<span className="font-mono">{source}_CLIENT_ID</span>
          {clientIdHint && (
            <>
              , <span className="font-mono">{clientIdHint}</span>
            </>
          )}
          )
        </>
      )}
      . Nothing to paste.
    </Notice>
  ) : vars.length ? (
    <p className="text-xs text-fg-subtle">
      Or set <span className="font-mono text-fg-muted">{vars.join(', ')}</span> in the backend .env and restart: the .env then always wins.
    </p>
  ) : null;

/* ------------------------------------------------------------------ add */

export const AddForm = ({entry, callbackUrl, onDone, onBack, busy}: {entry: CatalogEntry; callbackUrl: string; onDone: () => void; onBack: () => void; busy: (b: boolean) => void}) => {
  const toast = useToast();
  const defaultKey = entry.configuredKeys.includes(entry.provider) ? `${entry.provider}-${entry.configuredKeys.length + 1}` : entry.provider;
  const [uniqueKey, setUniqueKey] = useState(defaultKey);
  const [displayName, setDisplayName] = useState(entry.displayName);
  const [creds, setCreds] = useState<CredentialInput>({scopes: scopesText(entry.suggestedScopes)});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const needsOauth = entry.credentialKind === 'oauth' || entry.credentialKind === 'custom';
  const needsApp = entry.credentialKind === 'app' || entry.credentialKind === 'custom';
  const fromEnv = entry.credentialKind === 'oauth' && entry.envCredentials;
  const [advanced, setAdvanced] = useState(!fromEnv);
  const keyOk = KEY_PATTERN.test(uniqueKey);
  const typedOauth = Boolean(creds.clientId?.trim() && creds.clientSecret?.trim() && !clientIdProblem(creds.clientId, entry.google));
  const canSave = keyOk && !saving && (!needsOauth || fromEnv || typedOauth) && (!needsApp || Boolean(creds.appId?.trim() && creds.appLink?.trim() && creds.privateKey?.trim()));

  const save = async () => {
    setSaving(true);
    busy(true);
    setError(null);
    try {
      // Blank client ID / secret: the server fills them from its .env.
      const body = fromEnv && !creds.clientId?.trim() && !creds.clientSecret?.trim() ? {scopes: creds.scopes} : creds;
      await nangoApi.create({provider: entry.provider, uniqueKey, displayName: displayName.trim() || undefined, ...body});
      toast(`${entry.displayName} added to Nango`);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
      busy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Logo url={entry.logoUrl} name={entry.displayName} size={40} />
        <div className="min-w-0">
          <div className="truncate font-semibold text-fg">{entry.displayName}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge>{entry.authMode ?? 'unknown auth'}</Badge>
            {entry.supported ? <Badge tone="good">Supported by RealtyVA</Badge> : <Badge tone="warn">Not supported yet</Badge>}
          </div>
        </div>
        {entry.docsUrl && (
          <a href={entry.docsUrl} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg">
            Nango guide <ExternalLink size={12} />
          </a>
        )}
      </div>

      {!entry.supported && <Notice tone="warn">RealtyVA has no importer for {entry.displayName} yet, so customers will not see it. Add it only if engineering asked for it.</Notice>}
      {error && <Notice tone="bad">{error}</Notice>}
      {entry.credentialKind === 'oauth' && <EnvHint found={fromEnv} vars={entry.envVars} source={entry.envSource} clientIdHint={entry.envClientIdHint} />}

      {fromEnv && (
        <button type="button" onClick={() => setAdvanced((v) => !v)} className="inline-flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg">
          <ChevronDown size={14} className={cx('transition-transform', advanced && 'rotate-180')} /> Advanced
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
            <label className="block">
              <span className={labelCls}>Integration key</span>
              <input className={cx(field, 'font-mono', !keyOk && 'border-bad/60')} value={uniqueKey} onChange={(e) => setUniqueKey(e.target.value.trim())} disabled={saving} spellCheck={false} />
              <span className={cx('mt-1 block text-xs', keyOk ? 'text-fg-subtle' : 'text-bad-ink')}>
                {keyOk ? 'Cannot be changed later. Keep the provider name unless you need two.' : 'Letters, digits, dots, dashes and underscores only.'}
              </span>
            </label>
            <label className="block">
              <span className={labelCls}>Display name</span>
              <input className={field} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={saving} />
            </label>
          </div>
          <CredentialFields kind={entry.credentialKind} value={creds} onChange={setCreds} disabled={saving} google={entry.google} requiredScopes={entry.supported ? entry.suggestedScopes : []} />
          {entry.supported && entry.suggestedScopes.length > 0 && needsOauth && (
            <p className="text-xs text-fg-subtle">Scopes are pre-filled with what RealtyVA needs. Removing one can break the import.</p>
          )}
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onBack} disabled={saving}>
          Back
        </Button>
        <Button variant="primary" icon={<Plus size={15} />} onClick={() => void save()} disabled={!canSave} loading={saving}>
          Add to Nango
        </Button>
      </div>
    </div>
  );
};

/* ----------------------------------------------------------------- edit */

export const EditForm = ({uniqueKey, onDone, onCancel, busy}: {uniqueKey: string; onDone: () => void; onCancel: () => void; busy: (b: boolean) => void}) => {
  const toast = useToast();
  const [detail, setDetail] = useState<ManagedIntegrationDetail | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [creds, setCreds] = useState<CredentialInput>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    nangoApi.detail(uniqueKey).then(
      (d) => {
        if (!live) return;
        setDetail(d);
        setDisplayName(d.displayName);
        setCreds({clientId: d.credentials?.clientId ?? '', scopes: scopesText(d.credentials?.scopes ?? []), appId: d.credentials?.appId ?? '', appLink: d.credentials?.appLink ?? ''});
      },
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [uniqueKey]);

  const run = async (body: CredentialInput & {displayName?: string; fromEnv?: boolean}, done: string) => {
    setSaving(true);
    busy(true);
    setError(null);
    try {
      await nangoApi.update(uniqueKey, body);
      toast(done);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
      busy(false);
    }
  };

  const save = () => {
    if (!detail) return;
    const body: CredentialInput & {displayName?: string} = {};
    if (displayName.trim() !== detail.displayName) body.displayName = displayName.trim();
    if (detail.credentialKind !== 'none') {
      if ((creds.clientId ?? '') !== (detail.credentials?.clientId ?? '')) body.clientId = creds.clientId;
      if (creds.clientSecret) body.clientSecret = creds.clientSecret;
      if ((creds.scopes ?? '') !== scopesText(detail.credentials?.scopes ?? [])) body.scopes = creds.scopes ?? '';
      if ((creds.appId ?? '') !== (detail.credentials?.appId ?? '')) body.appId = creds.appId;
      if ((creds.appLink ?? '') !== (detail.credentials?.appLink ?? '')) body.appLink = creds.appLink;
      if (creds.privateKey) body.privateKey = creds.privateKey;
    }
    if (!Object.keys(body).length) return setError('Nothing changed.');
    void run(body, 'Saved in Nango');
  };

  if (!detail) {
    return error ? (
      <div className="space-y-3">
        <Notice tone="bad">{error}</Notice>
        <Button variant="ghost" onClick={onCancel}>
          Close
        </Button>
      </div>
    ) : (
      <div className="space-y-3" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-lg bg-surface-2" />
        ))}
      </div>
    );
  }

  const oauthish = detail.credentialKind === 'oauth' || detail.credentialKind === 'custom';
  return (
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}
      {detail.credentialProblem && <Notice tone="bad">Customers cannot connect until this is fixed: {detail.credentialProblem}</Notice>}
      {detail.missingFields.length > 0 && <Notice tone="warn">Nango still needs: {detail.missingFields.join(', ')}.</Notice>}
      {detail.credentialKind === 'oauth' &&
        (detail.envCredentials ? (
          <div
            className={cx(
              'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-[13px]',
              detail.envDiffers || detail.credentialProblem ? 'border-warn/30 bg-warn-soft text-warn-ink' : 'border-good/30 bg-good-soft text-good-ink',
            )}
          >
            <span className="inline-flex items-center gap-2">
              <FileKey2 size={15} className="shrink-0" />
              {detail.envDiffers
                ? `The .env (${detail.envSource}_*) has different keys than Nango. They replace these on the next Connect, or now with this button.`
                : `Keys come from the server’s .env (${detail.envSource}_*, ${detail.envClientIdHint}). Edit them there.`}
            </span>
            <Button
              size="sm"
              variant={detail.envDiffers || detail.credentialProblem ? 'primary' : 'secondary'}
              icon={<FileKey2 size={14} />}
              onClick={() => void run({fromEnv: true}, 'Keys from .env saved in Nango')}
              loading={saving}
            >
              Use .env keys
            </Button>
          </div>
        ) : (
          <EnvHint found={false} vars={detail.envVars} />
        ))}
      {detail.liveConnections > 0 && (
        <Notice tone="info">
          {detail.liveConnections} customer account{detail.liveConnections === 1 ? ' is' : 's are'} connected through it. A new client ID or fewer scopes can make them reconnect.
        </Notice>
      )}

      {oauthish && detail.google && <GoogleChecklist name={detail.displayName} callbackUrl={detail.oauthCallbackUrl} />}
      {oauthish && <CopyField title="Redirect / callback URL" value={detail.oauthCallbackUrl} />}
      {detail.webhookUrl && <CopyField title="Provider webhook URL" value={detail.webhookUrl} hint="Only needed if this provider sends webhooks to Nango." />}

      <label className="block">
        <span className={labelCls}>Display name</span>
        <input className={field} value={displayName} onChange={(e) => setDisplayName(e.target.value)} disabled={saving} />
      </label>

      <CredentialFields kind={detail.credentialKind} value={creds} onChange={setCreds} disabled={saving} google={detail.google} requiredScopes={detail.requiredScopes} stored={detail.credentials} />
      {detail.requiredScopes.length > 0 && (
        <p className="text-xs text-fg-subtle">
          RealtyVA needs: <span className="font-mono">{detail.requiredScopes.join(' ')}</span>
        </p>
      )}

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button variant="primary" icon={<Check size={15} />} onClick={save} loading={saving}>
          Save
        </Button>
      </div>
    </div>
  );
};

/* --------------------------------------------------------------- delete */

/** Confirmed by typing the key. A key in use deletes the customers' connections too: said plainly. */
export const DeleteForm = ({integration, onDone, onCancel, busy}: {integration: ManagedIntegration; onDone: () => void; onCancel: () => void; busy: (b: boolean) => void}) => {
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const inUse = integration.liveConnections > 0;

  const remove = async () => {
    setDeleting(true);
    busy(true);
    setError(null);
    try {
      const res = await nangoApi.remove(integration.uniqueKey, inUse);
      toast(
        res.connectionsAffected
          ? `${integration.displayName} deleted. ${res.connectionsAffected} connected account${res.connectionsAffected === 1 ? ' was' : 's were'} disconnected.`
          : `${integration.displayName} deleted from Nango`,
      );
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDeleting(false);
      busy(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && <Notice tone="bad">{error}</Notice>}
      <Notice tone={inUse ? 'bad' : 'warn'}>
        {inUse
          ? `${integration.liveConnections} customer account${integration.liveConnections === 1 ? ' is' : 's are'} connected through this integration. Deleting it removes those connections in Nango and disconnects them in RealtyVA (their imported leads stay). This cannot be undone.`
          : 'The integration and its app credentials are removed from Nango. Customers cannot connect this provider until it is added again.'}
      </Notice>
      <label className="block">
        <span className={labelCls}>
          Type <span className="font-mono text-fg">{integration.uniqueKey}</span> to confirm
        </span>
        <input
          className={cx(field, 'font-mono')}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && typed === integration.uniqueKey && void remove()}
          disabled={deleting}
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={deleting}>
          Cancel
        </Button>
        <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => void remove()} disabled={typed !== integration.uniqueKey} loading={deleting}>
          {inUse ? 'Delete and disconnect' : 'Delete from Nango'}
        </Button>
      </div>
    </div>
  );
};
