import {ArrowLeft, Check, Copy, FileKey2, KeyRound, Pencil, PlugZap, RefreshCw, Trash2, Users} from 'lucide-react';
import {useEffect, useState, type ReactNode} from 'react';
import {Button, KV, StatusPill, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {cx, num, timeAgo} from '@/lib/format';
import {envLinesFor, HEALTH_TONE, nangoApi, type AppView, type CatalogEntry, type ManagedIntegration} from '@/lib/nango';
import {AddForm, CopyField, EditForm, GoogleChecklist, Notice} from './NangoForms';

type View = 'overview' | 'edit' | 'add';

const EXPLAIN_TONE = {good: 'good', bad: 'bad', warn: 'warn', info: 'info', neutral: 'info'} as const;

const Step = ({n, title, children, done}: {n: number; title: string; children?: ReactNode; done?: boolean}) => (
  <li className="relative flex gap-3 pb-5 last:pb-0">
    <span className={cx('z-10 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold', done ? 'bg-good text-white' : 'border border-line-strong bg-surface text-fg-muted')}>
      {done ? <Check size={13} strokeWidth={3} /> : n}
    </span>
    <div className="min-w-0 flex-1 pt-0.5">
      <div className="text-sm font-medium text-fg">{title}</div>
      {children && <div className="mt-2 space-y-2 text-[13px] text-fg-body">{children}</div>}
    </div>
  </li>
);

const Section = ({title, children}: {title: string; children: ReactNode}) => (
  <section>
    <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-subtle uppercase">{title}</h3>
    {children}
  </section>
);

/**
 * One app RealtyVA supports: where it stands in plain words, how to set it up, and what can be done
 * with it. Everything that changes Nango goes through the page (onApply, onDelete) so the list and
 * this panel never disagree.
 */
export const AppDrawerBody = ({
  app,
  callbackUrl,
  applying,
  onApply,
  onRecheck,
  rechecking,
  onChanged,
  onDelete,
  busy,
}: {
  app: AppView;
  callbackUrl: string;
  applying: boolean;
  onApply: () => void;
  onRecheck: () => void;
  rechecking: boolean;
  onChanged: () => void;
  onDelete: (i: ManagedIntegration) => void;
  busy: (b: boolean) => void;
}) => {
  const toast = useToast();
  const [view, setView] = useState<View>('overview');
  const [entry, setEntry] = useState<CatalogEntry | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);
  const {row, integration, health} = app;

  // The add form needs the provider's catalog entry (auth mode, suggested scopes, .env state).
  useEffect(() => {
    if (view !== 'add' || entry) return;
    let live = true;
    nangoApi.catalog(row.provider, 10).then(
      (list) => {
        if (!live) return;
        const found = list.find((e) => e.provider === row.provider);
        if (found) setEntry(found);
        else setEntryError(`Nango’s catalog has no provider called “${row.provider}”.`);
      },
      (e) => live && setEntryError(e instanceof ApiError ? e.message : 'Could not load Nango’s catalog.'),
    );
    return () => {
      live = false;
    };
  }, [view, entry, row.provider]);

  const back = (
    <button onClick={() => setView('overview')} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
      <ArrowLeft size={14} /> Back to {row.displayName}
    </button>
  );

  if (view === 'edit' && integration)
    return (
      <>
        {back}
        <EditForm
          uniqueKey={integration.uniqueKey}
          busy={busy}
          onCancel={() => setView('overview')}
          onDone={() => {
            setView('overview');
            onChanged();
          }}
        />
      </>
    );

  if (view === 'add')
    return (
      <>
        {back}
        {entryError ? (
          <Notice tone="bad">{entryError}</Notice>
        ) : !entry ? (
          <div className="h-40 animate-pulse rounded-lg bg-surface-2" />
        ) : (
          <AddForm
            entry={entry}
            callbackUrl={callbackUrl}
            busy={busy}
            onBack={() => setView('overview')}
            onDone={() => {
              setView('overview');
              onChanged();
            }}
          />
        )}
      </>
    );

  const oauth = row.credentialKind === 'oauth';
  const needsSetup = oauth && !integration && (row.env.state === 'missing' || row.env.state === 'half' || row.env.state === 'invalid');
  const lines = envLinesFor(row);

  return (
    <div className="space-y-6">
      {/* Where it stands, and the one thing to do next. */}
      <div className="space-y-3">
        <Notice tone={EXPLAIN_TONE[HEALTH_TONE[health]]}>{app.explain}</Notice>
        {row.error && health !== 'live' && <Notice tone="bad">{row.error}</Notice>}
        <div className="flex flex-wrap gap-2">
          {row.action === 'create' && (
            <Button variant="primary" icon={<PlugZap size={15} />} loading={applying} onClick={onApply}>
              {row.credentialKind === 'none' ? 'Add to Nango' : 'Add with .env keys'}
            </Button>
          )}
          {row.action === 'update' && (
            <Button variant="primary" icon={<FileKey2 size={15} />} loading={applying} onClick={onApply}>
              Apply .env keys
            </Button>
          )}
          {needsSetup && (
            <Button variant="primary" icon={<RefreshCw size={15} className={cx(rechecking && 'animate-spin')} />} disabled={rechecking} onClick={onRecheck}>
              Check .env again
            </Button>
          )}
          {!integration && (needsSetup || health === 'manual') && (
            <Button variant={health === 'manual' ? 'primary' : 'secondary'} icon={<KeyRound size={15} />} onClick={() => setView('add')}>
              {health === 'manual' ? 'Set up' : 'Enter keys here instead'}
            </Button>
          )}
          {integration && (
            <Button icon={<Pencil size={15} />} onClick={() => setView('edit')}>
              Edit settings
            </Button>
          )}
        </div>
      </div>

      {needsSetup && (
        <Section title="How to set it up">
          <ol className="relative before:absolute before:top-3 before:bottom-3 before:left-3 before:w-px before:bg-line">
            <Step n={1} title={`Create an OAuth app for ${row.displayName}`}>
              {row.google ? (
                <GoogleChecklist name={row.displayName} callbackUrl={callbackUrl} />
              ) : (
                <p>In {row.displayName}’s developer settings, create an OAuth app (sometimes called “public app” or “client”). Use this as its redirect URL:</p>
              )}
              <CopyField title="Redirect URL" value={callbackUrl} />
            </Step>
            <Step n={2} title="Put its keys in the backend .env">
              <p>Add these lines and paste the values from the provider:</p>
              <div className="relative">
                <pre className="overflow-auto rounded-lg border border-line bg-surface-2 p-3 pr-20 font-mono text-xs leading-5 text-fg-body">{lines}</pre>
                <Button
                  size="sm"
                  className="absolute top-2 right-2"
                  icon={<Copy size={13} />}
                  onClick={() =>
                    void navigator.clipboard.writeText(lines).then(
                      () => toast('Copied'),
                      () => toast('Could not copy', 'bad'),
                    )
                  }
                >
                  Copy
                </Button>
              </div>
              {row.google && <p className="text-xs text-fg-subtle">One Google OAuth client serves every Google app (Sheets, Forms, Gmail).</p>}
            </Step>
            <Step n={3} title="Save the file and press “Check .env again”">
              <p>The server reads the .env again by itself. No restart. Then add it with one click.</p>
            </Step>
          </ol>
        </Section>
      )}

      <Section title="Details">
        <div className="divide-y divide-line rounded-lg border border-line px-3">
          <KV k="Keys">{app.keysFrom}</KV>
          {row.env.clientIdHint && (
            <KV k="Client ID in .env">
              <span className="font-mono text-xs">{row.env.clientIdHint}</span>
            </KV>
          )}
          {row.env.scopesSet && <KV k="Scopes">Set in the .env</KV>}
          <KV k="Provider">
            <span className="font-mono text-xs">{row.provider}</span>
          </KV>
          {integration && (
            <KV k="Integration key">
              <span className="font-mono text-xs">{integration.uniqueKey}</span>
            </KV>
          )}
          <KV k="Customer accounts">
            <span className="inline-flex items-center gap-1.5">
              <Users size={13} className="text-fg-subtle" />
              {num(row.nango.liveConnections)} connected
            </span>
          </KV>
          {integration?.updatedAt && <KV k="Last changed in Nango">{timeAgo(integration.updatedAt)}</KV>}
        </div>
      </Section>

      {integration && (
        <Section title="Remove">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-bad/25 p-3">
            <p className="max-w-sm text-[13px] text-fg-muted">
              {row.nango.liveConnections
                ? `Disconnects ${num(row.nango.liveConnections)} customer account${row.nango.liveConnections === 1 ? '' : 's'}. Their imported leads stay.`
                : 'Customers can no longer connect it until it is added again.'}
            </p>
            <Button variant="danger" size="sm" icon={<Trash2 size={14} />} onClick={() => onDelete(integration)}>
              Remove from Nango
            </Button>
          </div>
        </Section>
      )}
    </div>
  );
};

export const AppDrawerTitle = ({app}: {app: AppView}) => (
  <span className="flex items-center gap-2">
    {app.row.displayName}
    <StatusPill tone={HEALTH_TONE[app.health]}>{app.label}</StatusPill>
  </span>
);
