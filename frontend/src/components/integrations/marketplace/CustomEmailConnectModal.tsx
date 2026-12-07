import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Mail, Save } from 'lucide-react';
import { ApiError, messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type MailLoginInput, type MailServer } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { SheetModal } from '../../common/SheetModal';
import { Notice } from '../../calendar/shared/ui';

type Security = 'tls' | 'starttls';

interface ServerForm {
  host: string;
  port: string;
  security: Security;
}

const fromServer = (s: MailServer): ServerForm => ({ host: s.host, port: String(s.port), security: s.secure ? 'tls' : 'starttls' });
const toServer = (f: ServerForm): Partial<MailServer> => ({ host: f.host.trim(), port: Number(f.port), secure: f.security === 'tls' });

/** Blank server names for the owner to fill in (no guessed host); the usual TLS ports. */
const BLANK: { imap: ServerForm; smtp: ServerForm } = { imap: { host: '', port: '993', security: 'tls' }, smtp: { host: '', port: '465', security: 'tls' } };

/** The port that usually goes with a security choice, when the port is still the other one's default. */
const portFor = (kind: 'imap' | 'smtp', security: Security, port: string) => {
  const pairs = kind === 'imap' ? { tls: '993', starttls: '143' } : { tls: '465', starttls: '587' };
  return port === pairs.tls || port === pairs.starttls || !port ? pairs[security] : port;
};

/** Failures fixed under the server settings (server not found, not answering, TLS). A refused password is not one. */
const SERVER_PROBLEM = /^INTEGRATION_LOGIN_(NOT_FOUND|HOST_NOT_FOUND|HOST_PRIVATE|UNREACHABLE|TLS_FAILED|FAILED)$/;

/** The server's own sentence for login problems (it names the host and what to change); the usual wording otherwise. */
const describe = (e: unknown): string => (e instanceof ApiError && e.code.startsWith('INTEGRATION_') && e.message ? e.message : messageFor(e));

/**
 * Connect any mailbox with IMAP/SMTP (cPanel, Roundcube, Zoho, Outlook…), or
 * update the login of one already connected. The server logs in to both IMAP
 * and SMTP before anything is stored; the password is never shown again.
 *
 * A new account needs only the email and password: the server finds the mail
 * servers itself (mail-discovery.ts). The server settings appear, blank, only
 * when it cannot, or when they were the problem.
 */
export const CustomEmailConnectModal: React.FC<{
  providerId: string;
  /** Set to update this account's login instead of connecting a new one. */
  connection?: IntegrationConnection | null;
  onClose: () => void;
  onDone: (connection: IntegrationConnection) => void;
}> = ({ providerId, connection, onClose, onDone }) => {
  const stored = connection?.login ?? null;
  const updating = Boolean(connection);
  const [email, setEmail] = useState(stored?.email ?? connection?.accountEmail ?? '');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState(stored && stored.username !== stored.email ? stored.username : '');
  // A stored account shows its servers on request; a new one only after a server problem.
  const [advanced, setAdvanced] = useState(false);
  const [custom, setCustom] = useState<{ imap: ServerForm; smtp: ServerForm } | null>(stored ? { imap: fromServer(stored.imap), smtp: fromServer(stored.smtp) } : null);
  const servers = custom ?? BLANK;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setServer = (kind: 'imap' | 'smtp', patch: Partial<ServerForm>) => {
    setCustom((c) => {
      const base = c ?? BLANK;
      const next = { ...base[kind], ...patch };
      if (patch.security) next.port = portFor(kind, patch.security, base[kind].port);
      return { ...base, [kind]: next };
    });
  };

  // Servers go out only when the settings are shown; otherwise the backend finds them.
  const manual = advanced || updating;
  const login = (): MailLoginInput => ({
    email: email.trim(),
    password,
    ...(username.trim() ? { username: username.trim() } : {}),
    ...(manual ? { imap: toServer(servers.imap), smtp: toServer(servers.smtp) } : {}),
  });

  const canSubmit = /.+@.+\..+/.test(email.trim()) && (updating || password.length > 0) && (!manual || (servers.imap.host.trim() && servers.smtp.host.trim()));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(updating ? await integrationsApi.updateLogin(connection!.id, login()) : await integrationsApi.connectWithLogin(providerId, login()));
    } catch (e) {
      setError(describe(e));
      // Server not found or not answering: show the server settings to enter it there.
      if (!advanced && e instanceof ApiError && SERVER_PROBLEM.test(e.code)) setAdvanced(true);
    } finally {
      setBusy(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';
  const input = 'w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500 disabled:opacity-60';

  const serverFields = (kind: 'imap' | 'smtp', title: string) => (
    <fieldset className="space-y-2">
      <legend className="text-2xs font-semibold text-slate-300 mb-1">{title}</legend>
      <div className="grid gap-2 sm:grid-cols-[1fr_88px_132px]">
        <input
          aria-label={`${title} server`}
          className={input}
          value={servers[kind].host}
          onChange={(e) => setServer(kind, { host: e.target.value })}
          placeholder="Server name from your email host"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
        />
        <input
          aria-label={`${title} port`}
          className={input}
          inputMode="numeric"
          value={servers[kind].port}
          onChange={(e) => setServer(kind, { port: e.target.value.replace(/\D/g, '').slice(0, 5) })}
          disabled={busy}
        />
        <Select aria-label={`${title} security`} value={servers[kind].security} onChange={(e) => setServer(kind, { security: e.target.value as Security })} disabled={busy}>
          <option value="tls">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
        </Select>
      </div>
    </fieldset>
  );

  return (
    <SheetModal
      title={updating ? 'Update email login' : 'Connect an email account'}
      subtitle={updating ? connection?.accountEmail ?? undefined : 'Any mailbox with IMAP and SMTP: cPanel, Roundcube, Zoho, Outlook…'}
      icon={<Mail className="w-4 h-4" />}
      onClose={onClose}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !busy) void save();
        }}
      >
        {error && <Notice tone="error">{error}</Notice>}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className={label} htmlFor="custom-email-address">
              Email address
            </label>
            <input
              id="custom-email-address"
              className={input}
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              placeholder="you@yourdomain.com"
              autoComplete="off"
              disabled={busy || updating}
              required
            />
          </div>
          <div>
            <label className={label} htmlFor="custom-email-password">
              Password
            </label>
            <input
              id="custom-email-password"
              className={input}
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              placeholder={updating ? '•••••••• leave blank to keep' : 'Mailbox password'}
              autoComplete="new-password"
              disabled={busy}
            />
          </div>
        </div>
        <p className="text-2xs text-slate-500">
          Use the same password you use to sign in to webmail (Roundcube). Only if your mailbox has two-step sign-in (Yahoo, Zoho, iCloud) do you need an
          “app password” from that provider’s security settings. Outlook / Microsoft 365 may not allow password sign-in at all.
        </p>

        {/* A new account: no server settings unless the server could not be found or reached. */}
        {updating && (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-2xs font-semibold text-slate-400 hover:text-slate-200"
            onClick={() => setAdvanced((v) => !v)}
            aria-expanded={advanced}
          >
            {advanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            Server settings {!advanced && servers.imap.host && <span className="font-normal text-slate-500">· {servers.imap.host}</span>}
          </button>
        )}

        {advanced && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 space-y-3">
            {serverFields('imap', 'Incoming (IMAP)')}
            {serverFields('smtp', 'Outgoing (SMTP)')}
            <div>
              <label className={label} htmlFor="custom-email-username">
                Username (if not the email address)
              </label>
              <input
                id="custom-email-username"
                className={input}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                }}
                placeholder={email || 'you@yourdomain.com'}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
            <p className="text-2xs text-slate-500">
              cPanel lists these under Email Accounts → Connect Devices. If the secure connection fails, use the server name shown there (often your host’s server, not mail.yourdomain.com).
            </p>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" size="sm" icon={<Save />} disabled={!canSubmit || busy} loading={busy}>
            {busy ? (manual ? 'Connecting…' : 'Finding mail server…') : updating ? 'Save login' : 'Connect'}
          </Button>
        </div>
      </form>
    </SheetModal>
  );
};
