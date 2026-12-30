import {AlertTriangle, Package, Pencil, Trash2} from 'lucide-react';
import {useEffect, useState, type ReactNode} from 'react';
import {Badge, Button, Card, CardHeader, Drawer, Empty, IconButton, Input, PageHeader, Segmented, Tabs, Toggle, useConfirm, useToast} from '@/components/ui';
import {ApiError} from '@/lib/api';
import {
  billingApi,
  creditCost,
  credits,
  creditsToTenths,
  dollarsToCents,
  marginShare,
  parseLevels,
  usd,
  usdMicros,
  wholeNumber,
  type BillingPlanRow,
  type BillingSettingsRow,
  type CreditPackRow,
  type Margin,
  type Pricing,
  type SettingsPatch,
} from '@/lib/billing';
import {cx, num, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {Notice} from './NangoForms';

type Tab = 'plans' | 'packs' | 'settings' | 'margin';
const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const percent = (share: number | null) => (share === null ? '—' : `${Math.round(share * 100)}%`);

/**
 * Pricing: what each plan and credit pack costs and includes, and the settings that turn AI cost into
 * credits. A change applies to every organization within seconds and is written to the audit log.
 */
export const Billing = () => {
  const [tab, setTab] = useState<Tab>('plans');
  const pricing = useApiGet<Pricing>('/admin/billing/pricing', 'Could not load pricing.');
  const [saved, setSaved] = useState<Pricing | null>(null);
  const data = saved ?? pricing.data;
  const toast = useToast();
  const done = (next: Pricing, msg: string) => {
    setSaved(next);
    toast(msg);
  };

  return (
    <>
      <PageHeader title="Billing" sub="Plans, AI credits and what they cost us. Changes apply to every organization within seconds." />

      {data?.settings && !data.settings.creditsEnforced && (
        <div className="mb-4">
          <Notice tone="info">
            <span className="font-medium">Credits are being measured only.</span> Every message on RealtyVA’s AI key is costed and deducted, and nothing is paused when an organization runs out. Turn on enforcement in Settings.
          </Notice>
        </div>
      )}

      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            {value: 'plans', label: 'Plans'},
            {value: 'packs', label: 'Credit Packs', count: data?.packs.length},
            {value: 'settings', label: 'Settings'},
            {value: 'margin', label: 'Credits vs Cost'},
          ]}
        />
      </div>

      {pricing.error && !data ? (
        <Card>
          <Empty icon={<AlertTriangle size={18} />} title="Could not load pricing" body={pricing.error.message} />
        </Card>
      ) : !data ? (
        <Card>
          <div className="space-y-2">
            {Array.from({length: 4}, (_, i) => (
              <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-2" />
            ))}
          </div>
        </Card>
      ) : (
        <>
          {tab === 'plans' && <PlansTab data={data} onSaved={done} />}
          {tab === 'packs' && <PacksTab data={data} onSaved={done} />}
          {tab === 'settings' && data.settings && <SettingsTab settings={data.settings} onSaved={done} />}
          {tab === 'settings' && !data.settings && <Notice tone="bad">The billing settings row is missing from the database. Run the migrations.</Notice>}
          {tab === 'margin' && <MarginTab />}
        </>
      )}
    </>
  );
};

type Saved = (next: Pricing, msg: string) => void;

const Field = ({label, hint, children}: {label: string; hint?: ReactNode; children: ReactNode}) => (
  <label className="block">
    <span className="text-[13px] font-medium text-fg">{label}</span>
    <div className="mt-1">{children}</div>
    {hint && <span className="mt-1 block text-[11px] text-fg-subtle">{hint}</span>}
  </label>
);

const Th = ({children, right}: {children?: ReactNode; right?: boolean}) => <th className={cx('px-3 py-2.5 font-medium first:pl-5', right && 'text-right')}>{children}</th>;

// ------------------------------------------------------------------ plans

const PlansTab = ({data, onSaved}: {data: Pricing; onSaved: Saved}) => {
  const [editing, setEditing] = useState<BillingPlanRow | null>(null);
  const value = data.settings?.creditValueMicros ?? 25_000;
  return (
    <Card pad={false}>
      <div className="px-5 pt-4">
        <CardHeader title="Plans" sub="Billed monthly, in US dollars. A new credit amount reaches each customer at their next billing month." />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
              <Th>Plan</Th>
              <Th right>Price / month</Th>
              <Th right>Users</Th>
              <Th right>AI credits / month</Th>
              <Th right>Credits cost us up to</Th>
              <Th>Updated</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.plans.map((p) => {
              const cost = creditCost(p.creditsTenths, p.priceCents, value);
              return (
                <tr key={p.key} className="border-t border-line/70 hover:bg-surface-2">
                  <td className="py-2.5 pl-5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-fg">{p.name}</span>
                      {p.recommended && <Badge tone="brand">Recommended</Badge>}
                      {!p.active && <Badge tone="neutral">Not on sale</Badge>}
                    </div>
                    <div className="text-[11px] text-fg-subtle">{p.description}</div>
                  </td>
                  <td className="px-3 text-right text-fg tnum">{p.key === 'trial' ? 'Free' : usd(p.priceCents)}</td>
                  <td className="px-3 text-right text-fg tnum">{num(p.usersIncluded)}</td>
                  <td className="px-3 text-right text-fg tnum">{credits(p.creditsTenths)}</td>
                  <td className="px-3 text-right text-fg-body tnum">
                    {usd(Math.round(cost.costCents))}
                    {cost.share !== null && <span className="text-fg-subtle"> · {percent(cost.share)} of price</span>}
                  </td>
                  <td className="px-3 text-xs text-fg-subtle">{timeAgo(p.updatedAt)}</td>
                  <td className="py-2 pr-4 text-right">
                    <IconButton label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                      <Pencil size={15} />
                    </IconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <PlanDrawer plan={editing} onClose={() => setEditing(null)} onSaved={(next, msg) => (setEditing(null), onSaved(next, msg))} />
    </Card>
  );
};

const PlanDrawer = ({plan, onClose, onSaved}: {plan: BillingPlanRow | null; onClose: () => void; onSaved: Saved}) => {
  const [f, setF] = useState({name: '', description: '', price: '', users: '', credits: '', active: true, recommended: false});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const trial = plan?.key === 'trial';

  useEffect(() => {
    if (plan) setF({name: plan.name, description: plan.description, price: String(plan.priceCents / 100), users: String(plan.usersIncluded), credits: String(plan.creditsTenths / 10), active: plan.active, recommended: plan.recommended});
    setErr(null);
  }, [plan]);

  const submit = async () => {
    if (!plan) return;
    const priceCents = trial ? 0 : dollarsToCents(f.price);
    const usersIncluded = wholeNumber(f.users, 1, 10_000);
    const creditsTenths = creditsToTenths(f.credits);
    if (!f.name.trim()) return setErr('The plan needs a name.');
    if (priceCents === null || (!trial && priceCents <= 0)) return setErr('The price is dollars and cents, above 0. For example 25 or 24.99.');
    if (usersIncluded === null) return setErr('Users is a whole number from 1.');
    if (creditsTenths === null) return setErr('Credits is a number such as 500 or 1500.');
    setBusy(true);
    setErr(null);
    try {
      const next = await billingApi.updatePlan(plan.key, {
        name: f.name.trim(),
        description: f.description.trim(),
        usersIncluded,
        creditsTenths,
        ...(trial ? {} : {priceCents, active: f.active, recommended: f.recommended}),
      });
      onSaved(next, `${f.name.trim()} saved`);
    } catch (e) {
      setErr(message(e, 'Could not save the plan.'));
    } finally {
      setBusy(false);
    }
  };

  const priceChanged = !!plan && !trial && dollarsToCents(f.price) !== plan.priceCents;
  const text = (k: 'name' | 'description' | 'price' | 'users' | 'credits') => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({...x, [k]: e.target.value}));

  return (
    <Drawer
      open={!!plan}
      onClose={onClose}
      title={plan?.name ?? ''}
      sub={trial ? 'What every new organization starts with' : 'Billed monthly, in US dollars'}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Notice tone="bad">{err}</Notice>}
        <Field label="Name">
          <Input value={f.name} onChange={text('name')} maxLength={60} />
        </Field>
        <Field label="Description" hint="One line under the name on the pricing page">
          <Input value={f.description} onChange={text('description')} maxLength={200} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {!trial && (
            <Field label="Price a month">
              <Input inputMode="decimal" value={f.price} onChange={text('price')} icon={<span className="text-xs">$</span>} />
            </Field>
          )}
          <Field label="Users included">
            <Input inputMode="numeric" value={f.users} onChange={text('users')} />
          </Field>
          <Field label={trial ? 'AI credits, once' : 'AI credits a month'}>
            <Input inputMode="decimal" value={f.credits} onChange={text('credits')} />
          </Field>
        </div>
        {priceChanged && (
          <Notice tone="warn">
            A new price needs a new price in Stripe. Until it is set up, this plan cannot be bought; customers already on it keep paying their current price.
          </Notice>
        )}
        {!trial && (
          <div className="space-y-3 rounded-lg border border-line p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-fg">On sale</span>
              <Toggle checked={f.active} onChange={(v) => setF((x) => ({...x, active: v}))} label="On sale" />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px] text-fg">Marked as recommended</span>
              <Toggle checked={f.recommended} onChange={(v) => setF((x) => ({...x, recommended: v}))} label="Recommended" />
            </div>
          </div>
        )}
        {trial && <p className="text-[11px] text-fg-subtle">The trial’s length is in Settings.</p>}
      </div>
    </Drawer>
  );
};

// ------------------------------------------------------------------ credit packs

const PacksTab = ({data, onSaved}: {data: Pricing; onSaved: Saved}) => {
  const [editing, setEditing] = useState<CreditPackRow | 'new' | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const value = data.settings?.creditValueMicros ?? 25_000;

  const remove = (p: CreditPackRow) =>
    confirm.ask({
      title: `Remove the ${credits(p.creditsTenths)}-credit pack?`,
      danger: true,
      cta: 'Remove',
      body: 'It can no longer be bought. A pack that was ever bought cannot be removed: take it off sale instead.',
      run: async () => {
        try {
          onSaved(await billingApi.deletePack(p.id), 'Pack removed');
        } catch (e) {
          toast(message(e, 'Could not remove the pack.'), 'bad');
        }
      },
    });

  return (
    <Card pad={false}>
      {confirm.node}
      <div className="px-5 pt-4">
        <CardHeader
          title="Credit packs"
          sub="Bought once, used after the month’s plan credits."
          right={
            <Button variant="primary" size="sm" onClick={() => setEditing('new')}>
              Add Pack
            </Button>
          }
        />
      </div>
      {data.packs.length === 0 ? (
        <Empty icon={<Package size={18} />} title="No credit packs" body="Customers cannot buy extra credits until there is one." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                <Th>Credits</Th>
                <Th right>Price</Th>
                <Th right>Per credit</Th>
                <Th right>Costs us up to</Th>
                <Th right>Valid</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {data.packs.map((p) => {
                const cost = creditCost(p.creditsTenths, p.priceCents, value);
                return (
                  <tr key={p.id} className="border-t border-line/70 hover:bg-surface-2">
                    <td className="py-2.5 pl-5">
                      <span className="font-medium text-fg tnum">{credits(p.creditsTenths)}</span> {!p.active && <Badge tone="neutral">Not on sale</Badge>}
                    </td>
                    <td className="px-3 text-right text-fg tnum">{usd(p.priceCents)}</td>
                    <td className="px-3 text-right text-fg-body tnum">{usdMicros((p.priceCents * 10_000) / (p.creditsTenths / 10))}</td>
                    <td className="px-3 text-right text-fg-body tnum">
                      {usd(Math.round(cost.costCents))} <span className="text-fg-subtle">· {percent(cost.share)}</span>
                    </td>
                    <td className="px-3 text-right text-fg-body tnum">{p.validMonths} months</td>
                    <td className="py-2 pr-4 text-right whitespace-nowrap">
                      <IconButton label="Edit pack" onClick={() => setEditing(p)}>
                        <Pencil size={15} />
                      </IconButton>
                      <IconButton label="Remove pack" onClick={() => remove(p)}>
                        <Trash2 size={15} />
                      </IconButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <PackDrawer editing={editing} onClose={() => setEditing(null)} onSaved={(next, msg) => (setEditing(null), onSaved(next, msg))} />
    </Card>
  );
};

const PackDrawer = ({editing, onClose, onSaved}: {editing: CreditPackRow | 'new' | null; onClose: () => void; onSaved: Saved}) => {
  const [f, setF] = useState({credits: '', price: '', months: '12', active: true});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const isNew = editing === 'new';

  useEffect(() => {
    setF(editing && editing !== 'new' ? {credits: String(editing.creditsTenths / 10), price: String(editing.priceCents / 100), months: String(editing.validMonths), active: editing.active} : {credits: '', price: '', months: '12', active: true});
    setErr(null);
  }, [editing]);

  const submit = async () => {
    const creditsTenths = creditsToTenths(f.credits);
    const priceCents = dollarsToCents(f.price);
    const validMonths = wholeNumber(f.months, 1, 120);
    if (!creditsTenths) return setErr('Credits is a number above 0, such as 500.');
    if (!priceCents) return setErr('The price is dollars and cents, above 0.');
    if (validMonths === null) return setErr('Valid for 1 to 120 months.');
    setBusy(true);
    setErr(null);
    try {
      const body = {creditsTenths, priceCents, validMonths, active: f.active};
      if (isNew) onSaved(await billingApi.createPack({...body, sortOrder: Math.min(1000, Math.round(creditsTenths / 5000))}), 'Pack added');
      else if (editing) onSaved(await billingApi.updatePack(editing.id, body), 'Pack saved');
    } catch (e) {
      setErr(message(e, 'Could not save the pack.'));
    } finally {
      setBusy(false);
    }
  };

  const text = (k: 'credits' | 'price' | 'months') => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({...x, [k]: e.target.value}));

  return (
    <Drawer
      open={editing !== null}
      onClose={onClose}
      title={isNew ? 'Add Pack' : 'Credit pack'}
      sub="A one-time purchase, in US dollars"
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy}>
            {isNew ? 'Add Pack' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Notice tone="bad">{err}</Notice>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Credits">
            <Input inputMode="decimal" value={f.credits} onChange={text('credits')} placeholder="500" />
          </Field>
          <Field label="Price">
            <Input inputMode="decimal" value={f.price} onChange={text('price')} placeholder="19" icon={<span className="text-xs">$</span>} />
          </Field>
          <Field label="Valid for (months)" hint="From the day it is bought">
            <Input inputMode="numeric" value={f.months} onChange={text('months')} />
          </Field>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line p-3">
          <span className="text-[13px] text-fg">On sale</span>
          <Toggle checked={f.active} onChange={(v) => setF((x) => ({...x, active: v}))} label="On sale" />
        </div>
        {!isNew && <p className="text-[11px] text-fg-subtle">Changes apply to new purchases. Packs already bought keep their credits and their end date.</p>}
      </div>
    </Drawer>
  );
};

// ------------------------------------------------------------------ settings

const formOf = (s: BillingSettingsRow) => ({
  creditValue: String(s.creditValueMicros / 1_000_000),
  rounding: String(s.roundingStepTenths / 10),
  extraUserPrice: String(s.extraUserPriceCents / 100),
  extraUserCredits: String(s.extraUserCreditsTenths / 10),
  levels: s.reminderLevels.join(', '),
  pause: String(s.assistantPausePercent),
  trialDays: String(s.trialDays),
  trialUsers: String(s.trialUsers),
});

const SettingsTab = ({settings, onSaved}: {settings: BillingSettingsRow; onSaved: Saved}) => {
  const [f, setF] = useState(formOf(settings));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const toast = useToast();

  useEffect(() => setF(formOf(settings)), [settings]);

  const text = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({...x, [k]: e.target.value}));
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(settings));

  const save = async () => {
    const value = /^\d{1,2}(\.\d{1,6})?$/.test(f.creditValue.trim()) ? Math.round(Number(f.creditValue) * 1_000_000) : null;
    const step = creditsToTenths(f.rounding);
    const patch: SettingsPatch = {};
    if (value === null || value < 100) return setErr('The value of a credit is in dollars, at least $0.0001. For example 0.025.');
    if (!step || step > 100) return setErr('Rounding is from 0.1 to 10 credits.');
    const extraPrice = dollarsToCents(f.extraUserPrice);
    const extraCredits = creditsToTenths(f.extraUserCredits);
    if (extraPrice === null) return setErr('The extra-user price is dollars and cents.');
    if (extraCredits === null) return setErr('Extra-user credits is a number such as 50.');
    const levels = parseLevels(f.levels);
    if (!levels) return setErr('Reminder levels: up to 5 different whole percents from 1 to 99, such as 40, 20, 10.');
    const pause = wholeNumber(f.pause, 0, 99);
    const trialDays = wholeNumber(f.trialDays, 1, 365);
    const trialUsers = wholeNumber(f.trialUsers, 1, 1000);
    if (pause === null) return setErr('The pause level is a whole percent from 0 to 99.');
    if (trialDays === null) return setErr('The trial lasts 1 to 365 days.');
    if (trialUsers === null) return setErr('Trial users is a whole number from 1.');
    Object.assign(patch, {creditValueMicros: value, roundingStepTenths: step, extraUserPriceCents: extraPrice, extraUserCreditsTenths: extraCredits, reminderLevels: levels, assistantPausePercent: pause, trialDays, trialUsers});
    setBusy(true);
    setErr(null);
    try {
      onSaved(await billingApi.updateSettings(patch), 'Settings saved');
    } catch (e) {
      setErr(message(e, 'Could not save the settings.'));
    } finally {
      setBusy(false);
    }
  };

  const enforce = (on: boolean) =>
    confirm.ask({
      title: on ? 'Pause AI when credits run out?' : 'Stop pausing AI?',
      danger: on,
      cta: on ? 'Turn On' : 'Turn Off',
      body: on
        ? 'From now on, an organization whose credits are used up cannot use the assistant on RealtyVA’s AI key until it buys credits or connects its own key. Check that customers have credits and can buy more first.'
        : 'Credits keep being counted and deducted, and no organization is paused when it runs out.',
      run: async () => {
        try {
          onSaved(await billingApi.updateSettings({creditsEnforced: on}), on ? 'Credits are now enforced' : 'Credits are measured only');
        } catch (e) {
          toast(message(e, 'Could not change it.'), 'bad');
        }
      },
    });

  return (
    <div className="space-y-4">
      {confirm.node}
      <Card>
        <CardHeader
          title="Enforcement"
          sub={settings.creditsEnforced ? 'AI on RealtyVA’s key pauses for an organization that has run out of credits.' : 'Credits are measured and deducted. Nothing is paused.'}
          right={<Segmented value={settings.creditsEnforced ? 'on' : 'off'} onChange={(v) => v !== (settings.creditsEnforced ? 'on' : 'off') && enforce(v === 'on')} options={[{value: 'off', label: 'Measure only'}, {value: 'on', label: 'Enforce'}]} />}
        />
      </Card>

      <Card>
        <CardHeader title="Credits" sub="Credits are used only when RealtyVA’s own AI key answers." />
        {err && (
          <div className="mb-4">
            <Notice tone="bad">{err}</Notice>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="AI cost one credit pays for" hint="The cost of every step of a message is added up, then rounded up once">
            <Input inputMode="decimal" value={f.creditValue} onChange={text('creditValue')} icon={<span className="text-xs">$</span>} />
          </Field>
          <Field label="Round up to (credits)" hint="0.1 = a message costs at least 0.1 credit">
            <Input inputMode="decimal" value={f.rounding} onChange={text('rounding')} />
          </Field>
          <Field label="Reminders at (% left)" hint="Of the month’s plan credits. 0% is always sent. They start over after every top-up.">
            <Input value={f.levels} onChange={text('levels')} placeholder="40, 20, 10" />
          </Field>
          <Field label="Pause the assistant at (% left)" hint="0 = only when no credits are left">
            <Input inputMode="numeric" value={f.pause} onChange={text('pause')} />
          </Field>
          <Field label="Extra user, price a month">
            <Input inputMode="decimal" value={f.extraUserPrice} onChange={text('extraUserPrice')} icon={<span className="text-xs">$</span>} />
          </Field>
          <Field label="Extra user, credits a month">
            <Input inputMode="decimal" value={f.extraUserCredits} onChange={text('extraUserCredits')} />
          </Field>
          <Field label="Free trial (days)" hint="For trials that start from now">
            <Input inputMode="numeric" value={f.trialDays} onChange={text('trialDays')} />
          </Field>
          <Field label="Free trial (users)">
            <Input inputMode="numeric" value={f.trialUsers} onChange={text('trialUsers')} />
          </Field>
        </div>
        <div className="mt-5 flex items-center justify-between gap-3">
          <span className="text-xs text-fg-subtle">Last changed {timeAgo(settings.updatedAt)}</span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => (setF(formOf(settings)), setErr(null))} disabled={!dirty}>
              Reset
            </Button>
            <Button variant="primary" onClick={save} loading={busy} disabled={!dirty}>
              Save
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
};

// ------------------------------------------------------------------ credits against cost

const RANGES = [
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
  {value: '90', label: '90 days'},
] as const;

const MarginTab = () => {
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const {data, error, loading} = useApiGet<Margin>(`/admin/billing/margin?days=${days}`, 'Could not load the numbers.');
  const value = data?.creditValueMicros ?? 25_000;
  const t = data?.totals;

  const facts: [string, string, string?][] = t
    ? [
        ['Messages on our key', num(t.messages), `${num(t.organizations)} organizations`],
        ['AI cost to us', usdMicros(t.costMicros), `${usdMicros(t.avgCostMicrosPerMessage)} a message`],
        ['Credits counted', credits(t.creditsTenths), `${credits(t.avgCreditsTenthsPerMessage)} a message`],
        ['Credits deducted', credits(t.chargedTenths), t.creditsTenths > t.chargedTenths ? `${credits(t.creditsTenths - t.chargedTenths)} had no balance to take from` : undefined],
        ['Kept of the credits’ value', percent(marginShare(t.creditsTenths, t.costMicros, value)), 'Only rounding up adds to it'],
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Segmented value={days} onChange={setDays} options={[...RANGES]} />
      </div>
      {error && !data ? (
        <Card>
          <Empty icon={<AlertTriangle size={18} />} title="Could not load the numbers" body={error.message} />
        </Card>
      ) : !data ? (
        <Card>
          <div className="h-24 animate-pulse rounded-lg bg-surface-2" />
        </Card>
      ) : (
        <div className={cx('space-y-4', loading && 'opacity-60')}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {facts.map(([label, big, small]) => (
              <Card key={label}>
                <div className="text-xs text-fg-subtle">{label}</div>
                <div className="mt-1 text-xl font-semibold text-fg tnum">{big}</div>
                {small && <div className="mt-0.5 text-[11px] text-fg-subtle">{small}</div>}
              </Card>
            ))}
          </div>

          <Card pad={false}>
            <div className="px-5 pt-4">
              <CardHeader title="By organization" sub="The 50 that cost the most" />
            </div>
            {data.byOrganization.length === 0 ? (
              <p className="px-5 pb-6 text-[13px] text-fg-subtle">No AI messages on RealtyVA’s key in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                      <Th>Organization</Th>
                      <Th right>Messages</Th>
                      <Th right>AI cost</Th>
                      <Th right>Credits counted</Th>
                      <Th right>Deducted</Th>
                      <Th right>Credits a message</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byOrganization.map((o) => (
                      <tr key={o.orgId} className="border-t border-line/70">
                        <td className="py-2.5 pl-5 font-medium text-fg">{o.name}</td>
                        <td className="px-3 text-right text-fg-body tnum">{num(o.messages)}</td>
                        <td className="px-3 text-right text-fg tnum">{usdMicros(o.costMicros)}</td>
                        <td className="px-3 text-right text-fg-body tnum">{credits(o.creditsTenths)}</td>
                        <td className="px-3 text-right text-fg-body tnum">{credits(o.chargedTenths)}</td>
                        <td className="px-3 text-right text-fg-body tnum">{o.messages ? credits(Math.round(o.creditsTenths / o.messages)) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {data.byModel.length > 0 && (
            <Card pad={false}>
              <div className="px-5 pt-4">
                <CardHeader title="By model" />
              </div>
              <table className="w-full text-sm">
                <tbody>
                  {data.byModel.map((m) => (
                    <tr key={`${m.provider}:${m.model}`} className="border-t border-line/70">
                      <td className="py-2.5 pl-5">
                        <code className="font-mono text-[13px] text-fg">{m.model}</code>
                      </td>
                      <td className="px-3 text-right text-fg-body tnum">{num(m.requests)} requests</td>
                      <td className="px-3 pr-5 text-right text-fg tnum">{usdMicros(m.costMicros)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
};
