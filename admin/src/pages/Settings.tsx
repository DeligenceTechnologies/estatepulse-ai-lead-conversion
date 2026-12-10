import {Copy, KeyRound, Plus, Save, ShieldCheck, Trash2, UserPlus} from 'lucide-react';
import {useState} from 'react';
import {Avatar, Badge, Button, Card, CardHeader, Input, Modal, PageHeader, Select, Tabs, Toggle, useConfirm, useToast} from '@/components/ui';
import {flags as SEED_FLAGS, PLAN_ORDER, PLANS, type Plan} from '@/data/seed';
import {money} from '@/lib/format';
import {Field} from './Organizations';

type Tab = 'general' | 'flags' | 'plans' | 'team' | 'security';

export const Settings = () => {
  const [tab, setTab] = useState<Tab>('general');
  return (
    <>
      <PageHeader title="Settings" sub="Platform-wide configuration. Changes are recorded in the audit log." />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          {value: 'general', label: 'General'},
          {value: 'flags', label: 'Feature flags'},
          {value: 'plans', label: 'Plans & pricing'},
          {value: 'team', label: 'Admin team'},
          {value: 'security', label: 'API & security'},
        ]}
      />
      <div className="mt-5">
        {tab === 'general' && <General />}
        {tab === 'flags' && <Flags />}
        {tab === 'plans' && <Plans />}
        {tab === 'team' && <Team />}
        {tab === 'security' && <Security />}
      </div>
    </>
  );
};

const Row = ({title, sub, children}: {title: string; sub?: string; children: React.ReactNode}) => (
  <div className="flex flex-col gap-3 border-b border-line py-4 last:border-0 sm:flex-row sm:items-center sm:justify-between">
    <div className="max-w-lg">
      <div className="text-sm font-medium text-fg">{title}</div>
      {sub && <div className="mt-0.5 text-[13px] text-fg-subtle">{sub}</div>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

const General = () => {
  const toast = useToast();
  const [maint, setMaint] = useState(false);
  const [signups, setSignups] = useState(true);
  const [trial, setTrial] = useState('14');
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader title="Platform" />
        <Row title="Support email" sub="Shown in app footers and transactional email.">
          <Input defaultValue="support@realtyva.ai" className="w-64" />
        </Row>
        <Row title="Default trial length" sub="New brokerages start on this many days of Professional.">
          <Select
            label="Trial length"
            value={trial}
            onChange={setTrial}
            options={[
              {value: '7', label: '7 days'},
              {value: '14', label: '14 days'},
              {value: '30', label: '30 days'},
            ]}
          />
        </Row>
        <Row title="Allow new signups" sub="Turn off to make the platform invite-only.">
          <Toggle checked={signups} onChange={setSignups} label="Allow new signups" />
        </Row>
        <Row title="Maintenance mode" sub="Customers see a maintenance page; outreach jobs pause. Admins can still sign in.">
          <Toggle checked={maint} onChange={(v) => (setMaint(v), toast(v ? 'Maintenance mode ON' : 'Maintenance mode off', v ? 'bad' : 'good'))} label="Maintenance mode" />
        </Row>
        <div className="mt-4 flex justify-end">
          <Button variant="primary" icon={<Save size={15} />} onClick={() => toast('Settings saved')}>
            Save changes
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Messaging compliance" />
        <Row title="Quiet hours" sub="No SMS before 8am or after 9pm lead-local time.">
          <Badge tone="good">Enforced</Badge>
        </Row>
        <Row title="STOP keyword handling" sub="Opt-outs sync to every brokerage.">
          <Badge tone="good">On</Badge>
        </Row>
        <Row title="10DLC campaign" sub="Telnyx brand verified.">
          <Badge tone="good">Approved</Badge>
        </Row>
      </Card>
    </div>
  );
};

const Flags = () => {
  const toast = useToast();
  const [flags, setFlags] = useState(SEED_FLAGS);
  const patch = (key: string, p: Partial<(typeof flags)[number]>) => setFlags((f) => f.map((x) => (x.key === key ? {...x, ...p} : x)));
  return (
    <Card pad={false}>
      <ul className="divide-y divide-line">
        {flags.map((f) => (
          <li key={f.key} className="grid gap-4 px-5 py-4 lg:grid-cols-[1fr_260px_auto] lg:items-center">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-fg">{f.name}</span>
                <code className="rounded bg-surface-3 px-1.5 py-0.5 text-[11px] text-fg-muted">{f.key}</code>
              </div>
              <p className="mt-0.5 text-[13px] text-fg-subtle">{f.description}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {f.plans.map((p) => (
                  <Badge key={p}>{PLANS[p].name}</Badge>
                ))}
              </div>
            </div>
            <div className={f.enabled ? '' : 'pointer-events-none opacity-40'}>
              <div className="mb-1 flex justify-between text-xs text-fg-subtle">
                <span>Rollout</span>
                <span className="font-medium text-fg tnum">{f.rollout}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={f.rollout}
                aria-label={`${f.name} rollout`}
                onChange={(e) => patch(f.key, {rollout: Number(e.target.value)})}
                onMouseUp={() => toast(`${f.name} rolled out to ${f.rollout}% of eligible brokerages`, 'info')}
                className="w-full accent-[var(--brand-600)]"
              />
            </div>
            <Toggle
              checked={f.enabled}
              label={f.name}
              onChange={(v) => {
                patch(f.key, {enabled: v, rollout: v && f.rollout === 0 ? 10 : f.rollout});
                toast(`${f.name} ${v ? 'enabled' : 'disabled'}`);
              }}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
};

const Plans = () => {
  const toast = useToast();
  const [prices, setPrices] = useState<Record<Plan, number>>(Object.fromEntries(PLAN_ORDER.map((p) => [p, PLANS[p].monthly])) as Record<Plan, number>);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {PLAN_ORDER.map((p) => (
          <Card key={p} className={p === 'PROFESSIONAL' ? 'ring-2 ring-brand-500' : ''}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-fg">{PLANS[p].name}</h3>
              {p === 'PROFESSIONAL' && <Badge tone="brand">Most popular</Badge>}
            </div>
            <div className="mt-3 flex items-baseline gap-1">
              <span className="text-3xl font-bold text-fg">{money(prices[p])}</span>
              <span className="text-sm text-fg-subtle">/mo</span>
            </div>
            <p className="text-xs text-fg-subtle">Yearly: {money(Math.round(prices[p] * 0.83))}/mo billed annually</p>
            <ul className="mt-4 space-y-1.5 text-[13px] text-fg-body">
              <li>{PLANS[p].seats} seats</li>
              <li>{PLANS[p].leads.toLocaleString()} leads</li>
              <li>{PLANS[p].aiCredits.toLocaleString()} AI credits / month</li>
            </ul>
            {p !== 'FREE' && (
              <div className="mt-4">
                <Field label="Monthly price (USD)">
                  <Input type="number" min={0} value={prices[p]} onChange={(e) => setPrices({...prices, [p]: Number(e.target.value)})} />
                </Field>
              </div>
            )}
          </Card>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3 text-[13px] text-fg-muted">
        Price changes apply to new subscriptions. Existing customers keep their price until you migrate them.
        <Button variant="primary" icon={<Save size={15} />} onClick={() => toast('New prices published to Stripe')}>
          Publish prices
        </Button>
      </div>
    </>
  );
};

const Team = () => {
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [team, setTeam] = useState([
    {name: 'Rohit Yadav', email: 'rohit@realtyva.ai', role: 'Super admin', twoFA: true, you: true},
    {name: 'Sunny Arora', email: 'sunny@realtyva.ai', role: 'Super admin', twoFA: true},
    {name: 'Manish K.', email: 'manish@realtyva.ai', role: 'Engineering', twoFA: true},
    {name: 'Priya Nair', email: 'priya@realtyva.ai', role: 'Support', twoFA: false},
    {name: 'Daniel Lee', email: 'daniel@realtyva.ai', role: 'Billing', twoFA: true},
  ]);
  const [invite, setInvite] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('Support');
  return (
    <>
      {node}
      <Card pad={false}>
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <div>
            <h2 className="text-[15px] font-semibold text-fg">Admin team</h2>
            <p className="text-[13px] text-fg-subtle">People who can sign in to this console.</p>
          </div>
          <Button variant="primary" icon={<UserPlus size={15} />} onClick={() => setInvite(true)}>
            Invite admin
          </Button>
        </div>
        <ul className="divide-y divide-line border-t border-line">
          {team.map((m) => (
            <li key={m.email} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <Avatar name={m.name} size={36} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 font-medium text-fg">
                  {m.name} {m.you && <Badge>You</Badge>}
                </div>
                <div className="text-xs text-fg-subtle">{m.email}</div>
              </div>
              <Badge tone={m.role === 'Super admin' ? 'brand' : 'neutral'}>{m.role}</Badge>
              {m.twoFA ? (
                <span className="flex items-center gap-1 text-xs text-good-ink">
                  <ShieldCheck size={13} /> 2FA
                </span>
              ) : (
                <Badge tone="warn">No 2FA</Badge>
              )}
              {!m.you && (
                <button
                  aria-label={`Remove ${m.name}`}
                  className="rounded-md p-1.5 text-fg-subtle hover:bg-bad-soft hover:text-bad-ink"
                  onClick={() =>
                    ask({
                      title: `Remove ${m.name}?`,
                      body: 'They lose access to the admin console immediately. Their past actions stay in the audit log.',
                      cta: 'Remove',
                      danger: true,
                      run: () => (setTeam((t) => t.filter((x) => x.email !== m.email)), toast(`${m.name} removed`)),
                    })
                  }
                >
                  <Trash2 size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Modal
        open={invite}
        onClose={() => setInvite(false)}
        title="Invite admin"
        footer={
          <>
            <Button variant="ghost" onClick={() => setInvite(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!/\S+@realtyva\.ai$/.test(email)}
              onClick={() => {
                setTeam((t) => [...t, {name: email.split('@')[0], email, role, twoFA: false}]);
                toast(`Invite sent to ${email}`);
                setEmail('');
                setInvite(false);
              }}
            >
              Send invite
            </Button>
          </>
        }
      >
        <div className="space-y-3.5">
          <Field label="Work email">
            <Input type="email" placeholder="name@realtyva.ai" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </Field>
          <Field label="Role">
            <Select
              label="Role"
              value={role}
              onChange={setRole}
              className="w-full"
              options={['Super admin', 'Engineering', 'Support', 'Billing', 'Read-only'].map((r) => ({value: r, label: r}))}
            />
          </Field>
          <p className="text-xs text-fg-subtle">Only @realtyva.ai addresses. Two-factor setup is required on first sign-in.</p>
        </div>
      </Modal>
    </>
  );
};

const Security = () => {
  const toast = useToast();
  const [keys, setKeys] = useState([
    {id: 'k1', name: 'Zapier production', prefix: 'rva_live_8f2c', created: 'Sep 14, 2026', last: '2 min ago'},
    {id: 'k2', name: 'Metabase reporting', prefix: 'rva_live_1b9e', created: 'Jul 2, 2026', last: '1 hour ago'},
  ]);
  const [enforce2fa, setEnforce2fa] = useState(true);
  const [ipAllow, setIpAllow] = useState(false);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader
          title="API keys"
          sub="Server-to-server access to the admin API."
          right={
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => {
                setKeys((k) => [...k, {id: `k${Date.now()}`, name: 'New key', prefix: `rva_live_${Math.random().toString(16).slice(2, 6)}`, created: 'Dec 10, 2026', last: 'Never'}]);
                toast('Key created — copy it now, it will not be shown again', 'info');
              }}
            >
              New key
            </Button>
          }
        />
        <ul className="space-y-2">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3 rounded-lg border border-line px-3.5 py-2.5">
              <KeyRound size={16} className="text-fg-subtle" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg">{k.name}</div>
                <div className="text-xs text-fg-subtle">
                  <code>{k.prefix}••••••••</code> · created {k.created} · used {k.last}
                </div>
              </div>
              <button aria-label="Copy key prefix" onClick={() => (navigator.clipboard?.writeText(k.prefix), toast('Prefix copied', 'info'))} className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-3 hover:text-fg">
                <Copy size={14} />
              </button>
              <button aria-label="Revoke key" onClick={() => (setKeys((x) => x.filter((y) => y.id !== k.id)), toast(`${k.name} revoked`, 'bad'))} className="rounded-md p-1.5 text-fg-subtle hover:bg-bad-soft hover:text-bad-ink">
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Access policy" />
        <Row title="Require two-factor for admins" sub="Admins without 2FA are blocked at sign-in.">
          <Toggle checked={enforce2fa} onChange={setEnforce2fa} label="Require two-factor" />
        </Row>
        <Row title="Restrict to office IPs" sub="Only allow sign-in from the allowlist below.">
          <Toggle checked={ipAllow} onChange={setIpAllow} label="Restrict IPs" />
        </Row>
        {ipAllow && <Input defaultValue="103.21.244.0/22, 49.36.0.0/16" className="mb-3" />}
        <Row title="Admin session timeout" sub="Signed out after this much inactivity.">
          <Badge>30 minutes</Badge>
        </Row>
        <Row title="Impersonation" sub="Staff 'sign in as' sessions are read-only and logged.">
          <Badge tone="good">Read-only</Badge>
        </Row>
      </Card>
    </div>
  );
};
