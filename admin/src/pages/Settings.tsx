import {Eye, EyeOff, Search} from 'lucide-react';
import {useMemo, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, CardHeader, CopyButton, Empty, Input, KV, Modal, PageHeader, StatusPill, Tabs, useConfirm, useToast} from '@/components/ui';
import {ApiError, adminApi, type AdminAccount, type AdminMe} from '@/lib/api';
import {goToWebsiteLogin} from '@/lib/app';
import {cx, date, timeAgo} from '@/lib/format';
import {pick} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {settingsApi, type PlatformSettings} from '@/lib/settings';
import {Notice} from './NangoForms';
import {Field} from './Organizations';

const TABS = ['account', 'team', 'platform'] as const;

/**
 * Settings: your own admin account (password, sessions), the admin team (add an admin), and what the
 * server runs with (its .env switches and services, read-only). Changes are recorded in the audit log.
 */
export const Settings = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'account');
  const me = useApiGet<AdminMe>('/admin/me', 'Could not load your account.');
  const team = useApiGet<AdminAccount[]>('/admin/admins', 'Could not load the admin team.');
  return (
    <>
      <PageHeader title="Settings" sub="Your account, the admin team and the platform" />
      <Tabs
        value={tab}
        onChange={(t) =>
          setParams(
            (p) => {
              if (t === 'account') p.delete('tab');
              else p.set('tab', t);
              return p;
            },
            {replace: true},
          )
        }
        tabs={[
          {value: 'account', label: 'My Account'},
          {value: 'team', label: 'Admin Team', count: team.data?.length || undefined},
          {value: 'platform', label: 'Platform'},
        ]}
      />
      <div className="mt-5">
        {tab === 'account' && <Account me={me.data} error={me.error?.message} />}
        {tab === 'team' && <Team me={me.data} list={team.data} error={team.error?.message} loading={team.loading} reload={team.reload} />}
        {tab === 'platform' && <Platform />}
      </div>
    </>
  );
};

const fullName = (a: {firstName: string; lastName: string; email: string}) => `${a.firstName} ${a.lastName}`.trim() || a.email;
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

// ------------------------------------------------------------------ my account

const Account = ({me, error}: {me: AdminMe | null; error?: string}) => {
  const {ask, node} = useConfirm();
  const toast = useToast();
  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!me) return <Card className="h-48 animate-pulse" children={null} />;
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      {node}
      <div className="space-y-4 xl:col-span-2">
        <Card>
          <div className="flex items-center gap-4">
            <Avatar name={fullName(me)} size={56} />
            <div className="min-w-0">
              <div className="truncate text-lg font-semibold text-fg">{fullName(me)}</div>
              <div className="flex items-center gap-1 text-sm text-fg-muted">
                <span className="truncate">{me.email}</span>
                <CopyButton value={me.email} label="Copy email" />
              </div>
              <div className="mt-2 flex gap-1.5">
                <Badge tone="brand">Admin</Badge>
                <StatusPill tone={me.status === 'active' ? 'good' : 'neutral'}>{me.status === 'active' ? 'Active' : me.status}</StatusPill>
              </div>
            </div>
          </div>
          <dl className="mt-4 border-t border-line pt-2">
            <KV k="Last Sign-in">{me.lastLoginAt ? timeAgo(me.lastLoginAt) : '—'}</KV>
            <KV k="Admin Since">{date(me.createdAt)}</KV>
          </dl>
        </Card>
        <Card>
          <CardHeader title="Sessions" sub="Every browser signed in as you" />
          <Button
            variant="danger"
            onClick={() =>
              ask({
                title: 'Sign out everywhere?',
                body: 'Every browser signed in as you is signed out, this one too.',
                cta: 'Sign Out Everywhere',
                danger: true,
                run: () => void settingsApi.signOutEverywhere().then(goToWebsiteLogin, (e) => toast(errorText(e, 'Could not sign out. Try again.'), 'bad')),
              })
            }
          >
            Sign Out Everywhere
          </Button>
        </Card>
      </div>
      <div className="xl:col-span-3">
        <PasswordCard />
      </div>
    </div>
  );
};

const PasswordInput = ({value, onChange, autoComplete, show}: {value: string; onChange: (v: string) => void; autoComplete: string; show: boolean}) => (
  <Input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} maxLength={128} />
);

const PasswordCard = () => {
  const toast = useToast();
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirmPassword, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checks = [
    {ok: newPassword.length >= 8, label: 'At least 8 characters'},
    {ok: !!newPassword && newPassword !== oldPassword, label: 'Different from the current one'},
    {ok: !!confirmPassword && newPassword === confirmPassword, label: 'Both new passwords match'},
  ];
  const ready = !!oldPassword && checks.every((c) => c.ok);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await settingsApi.changePassword({oldPassword, newPassword, confirmPassword});
      toast('Password changed. Sign in again.');
      setTimeout(goToWebsiteLogin, 1200);
    } catch (e) {
      setError(errorText(e, 'Could not change the password. Try again.'));
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Change Password"
        sub="You'll sign in again after"
        right={
          <button className="flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg" onClick={() => setShow((s) => !s)}>
            {show ? <EyeOff size={14} /> : <Eye size={14} />}
            {show ? 'Hide' : 'Show'}
          </button>
        }
      />
      <form
        className="space-y-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void save();
        }}
      >
        <Field label="Current Password">
          <PasswordInput value={oldPassword} onChange={setOld} autoComplete="current-password" show={show} />
        </Field>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="New Password">
            <PasswordInput value={newPassword} onChange={setNew} autoComplete="new-password" show={show} />
          </Field>
          <Field label="Confirm New Password">
            <PasswordInput value={confirmPassword} onChange={setConfirm} autoComplete="new-password" show={show} />
          </Field>
        </div>
        <ul className="space-y-1 text-[13px]">
          {checks.map((c) => (
            <li key={c.label} className={cx('flex items-center gap-2', c.ok ? 'text-good-ink' : 'text-fg-subtle')}>
              <span className={cx('size-1.5 rounded-full', c.ok ? 'bg-good' : 'bg-fg-subtle/50')} />
              {c.label}
            </li>
          ))}
        </ul>
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
            Change Password
          </Button>
        </div>
      </form>
    </Card>
  );
};

// ------------------------------------------------------------------ admin team

const Team = ({me, list, error, loading, reload}: {me: AdminMe | null; list: AdminAccount[] | null; error?: string; loading: boolean; reload: () => Promise<void>}) => {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (list ?? []).filter((a) => !term || fullName(a).toLowerCase().includes(term) || a.email.toLowerCase().includes(term));
  }, [list, q]);

  return (
    <Card pad={false}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Admin Team</h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">People who can sign in to this console</p>
        </div>
        <div className="flex items-center gap-2">
          <Input icon={<Search size={15} />} placeholder="Search admins" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add Admin
          </Button>
        </div>
      </div>
      {error && !list ? (
        <div className="px-5 pb-5">
          <Notice tone="bad">{error}</Notice>
        </div>
      ) : !list && loading ? (
        <div className="h-40 animate-pulse border-t border-line" />
      ) : rows.length === 0 ? (
        <Empty icon={<Search size={20} />} title="No Admins Found" body={q ? 'Nothing matches that search.' : undefined} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="border-y border-line text-left text-xs text-fg-subtle">
              <tr>
                <th className="py-2.5 pl-5 font-medium">Admin</th>
                <th className="px-3 font-medium">Status</th>
                <th className="px-3 font-medium">Last Sign-in</th>
                <th className="px-3 pr-5 font-medium">Added</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((a) => (
                <tr key={a.id} className="hover:bg-surface-2/60">
                  <td className="py-3 pl-5">
                    <span className="flex items-center gap-3">
                      <Avatar name={fullName(a)} size={34} />
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 font-medium text-fg">
                          <span className="truncate">{fullName(a)}</span>
                          {me?.id === a.id && <Badge>You</Badge>}
                        </span>
                        <span className="block truncate text-xs text-fg-subtle">{a.email}</span>
                      </span>
                    </span>
                  </td>
                  <td className="px-3">
                    <StatusPill tone={a.status === 'active' ? 'good' : 'bad'}>{a.status === 'active' ? 'Active' : 'Suspended'}</StatusPill>
                  </td>
                  <td className="px-3 whitespace-nowrap text-fg-muted">{a.lastLoginAt ? timeAgo(a.lastLoginAt) : 'Never'}</td>
                  <td className="px-3 pr-5 whitespace-nowrap text-fg-muted">{date(a.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddAdmin
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          void reload();
        }}
      />
    </Card>
  );
};

const randomPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

const AddAdmin = ({open, onClose, onAdded}: {open: boolean; onClose: () => void; onAdded: () => void}) => {
  const toast = useToast();
  const [form, setForm] = useState({firstName: '', lastName: '', email: '', password: ''});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({...f, [k]: e.target.value}));
  const valid = form.firstName.trim() && form.lastName.trim() && /^\S+@\S+\.\S+$/.test(form.email.trim()) && form.password.length >= 8;
  const close = () => {
    setForm({firstName: '', lastName: '', email: '', password: ''});
    setError(null);
    onClose();
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await adminApi.createAdmin({...form, email: form.email.trim()});
      toast(`${fullName(a)} added. Share the password with them.`);
      setForm({firstName: '', lastName: '', email: '', password: ''});
      onAdded();
    } catch (e) {
      setError(errorText(e, 'Could not add the admin. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Add Admin"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} loading={busy} onClick={() => void submit()}>
            Add Admin
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="First Name">
            <Input value={form.firstName} onChange={set('firstName')} maxLength={100} autoFocus />
          </Field>
          <Field label="Last Name">
            <Input value={form.lastName} onChange={set('lastName')} maxLength={100} />
          </Field>
        </div>
        <Field label="Email">
          <Input type="email" placeholder="name@realtyva.ai" value={form.email} onChange={set('email')} maxLength={255} />
        </Field>
        <Field label="Temporary Password">
          <div className="flex gap-2">
            <Input value={form.password} onChange={set('password')} maxLength={128} className="flex-1 font-mono" />
            <Button onClick={() => setForm((f) => ({...f, password: randomPassword()}))}>Generate</Button>
            {form.password && <CopyButton value={form.password} label="Copy password" />}
          </div>
        </Field>
        <p className="text-xs text-fg-subtle">A new account with full admin access. They can change the password in Settings.</p>
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </Modal>
  );
};

// ------------------------------------------------------------------ platform

const Platform = () => {
  const {data, error} = useApiGet<PlatformSettings>('/admin/settings', 'Could not load the platform settings.');
  if (error && !data) return <Notice tone="bad">{error.message}</Notice>;
  if (!data) return <Card className="h-64 animate-pulse" children={null} />;
  const e = data.environment;
  const s = data.sessions;
  return (
    <div className="space-y-4">
      <Notice tone="info">Read from the server's .env. To change one, edit .env and restart the server.</Notice>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card pad={false} className="xl:col-span-2">
          <div className="px-5 pt-5">
            <CardHeader title="Features" sub={`${data.switches.filter((x) => x.on).length} of ${data.switches.length} on`} />
          </div>
          <ul className="divide-y divide-line border-t border-line">
            {data.switches.map((x) => (
              <li key={x.key} className="flex items-center gap-4 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-fg">{x.label}</div>
                  <div className="text-[13px] text-fg-subtle">{x.purpose}</div>
                </div>
                <code className="hidden rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-fg-muted md:block" title={x.set ? 'Set in .env' : 'Not in .env: the default applies'}>
                  {x.key}
                </code>
                <StatusPill tone={x.on ? 'good' : 'neutral'}>{x.on ? 'On' : 'Off'}</StatusPill>
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader title="Server" right={<Badge tone={e.env === 'production' ? 'good' : 'warn'}>{e.env}</Badge>} />
            <dl>
              <KV k="Website">
                <Url value={e.appUrl} />
              </KV>
              <KV k="API">
                <Url value={e.apiUrl} />
              </KV>
              <KV k="Admin">
                <Url value={e.adminUrl} />
              </KV>
              <KV k="Support Alerts">{e.supportEmail ?? <Dash />}</KV>
              <KV k="Node">{e.node.replace(/^v/, '')}</KV>
            </dl>
          </Card>
          <Card>
            <CardHeader title="Sign-in Policy" />
            <dl>
              <KV k="Session Length">{s.sessionHours} hours</KV>
              <KV k="Keep Me Signed In">{s.keepSignedInDays} days</KV>
              <KV k="Token Refresh">Every {s.accessMinutes} min</KV>
              <KV k="Password">{s.passwordMinLength}+ characters</KV>
              <KV k="Secure Cookies">{s.secureCookies ? 'On' : 'Off'}</KV>
            </dl>
          </Card>
        </div>
      </div>
      <Card pad={false}>
        <div className="px-5 pt-5">
          <CardHeader title="Services" sub={`${data.services.filter((x) => x.on).length} of ${data.services.length} set up`} />
        </div>
        <div className="grid border-t border-line sm:grid-cols-2 xl:grid-cols-4">
          {data.services.map((x) => (
            <div key={x.key} className="border-b border-line px-5 py-4 sm:border-r">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-fg">{x.label}</span>
                <StatusPill tone={x.on ? 'good' : 'warn'}>{x.on ? 'Set Up' : 'Not Set'}</StatusPill>
              </div>
              <div className="mt-0.5 text-xs text-fg-subtle">{x.provider}</div>
              <div className={cx('mt-2 truncate text-[13px]', x.on ? 'text-fg-body' : 'text-warn-ink')} title={x.detail}>
                {x.detail}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
};

const Dash = () => <span className="text-fg-subtle">Not set</span>;

const Url = ({value}: {value: string | null}): ReactNode =>
  value ? (
    <span className="flex items-center gap-1">
      <span className="max-w-48 truncate" title={value}>
        {value.replace(/^https?:\/\//, '')}
      </span>
      <CopyButton value={value} label="Copy address" />
    </span>
  ) : (
    <Dash />
  );
