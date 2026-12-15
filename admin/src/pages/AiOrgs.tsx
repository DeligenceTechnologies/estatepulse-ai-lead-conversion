import {AlertTriangle, Building2, Search, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Badge, Button, Card, Empty, IconButton, Input, Modal, Select, Tabs, useToast} from '@/components/ui';
import {aiApi, BUDGET_SOURCE, usd, type AiOrgList, type AiOrgRow} from '@/lib/ai';
import {ApiError} from '@/lib/api';
import {cx, dateTime, num, pct, timeAgo} from '@/lib/format';
import {pick, type Update} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {Pager} from './DemoCalls';
import {Notice} from './NangoForms';

const FILTERS = ['all', 'active', 'near', 'over', 'custom', 'off'] as const;
const SORTS = [
  {value: 'spend', label: 'Most spent'},
  {value: 'share', label: 'Closest to limit'},
  {value: 'requests', label: 'Most requests'},
  {value: 'last', label: 'Used most recently'},
  {value: 'name', label: 'Name'},
] as const;
const PAGE_SIZE = 25;

const tone = (o: AiOrgRow): 'good' | 'warn' | 'bad' => (o.budgetMicros === 0 || (o.share !== null && o.share >= 100) ? 'bad' : o.share !== null && o.share >= 80 ? 'warn' : 'good');

/** Each office's month against its limit, and staff's own limit for an office. */
export const AiOrgsTab = ({params, update, refreshKey}: {params: URLSearchParams; update: Update; refreshKey: number}) => {
  const filter = pick(params.get('ofilter'), FILTERS, 'all');
  const sort = pick(
    params.get('osort'),
    SORTS.map((s) => s.value),
    'spend',
  );
  const page = Math.max(1, Math.floor(Number(params.get('opage')) || 1));
  const q = params.get('oq') ?? '';
  const [text, setText] = useState(q);
  const [editing, setEditing] = useState<AiOrgRow | null>(null);

  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({oq: text.trim() || null, opage: null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({filter, sort, page: String(page), pageSize: String(PAGE_SIZE), ...(q ? {q} : {})});
  const {data, error, loading, reload} = useApiGet<AiOrgList>(`/admin/ai/organizations?${qs}`, 'Could not load the offices.');
  useEffect(() => {
    if (refreshKey) void reload();
  }, [refreshKey, reload]);
  useEffect(() => {
    if (data && data.page !== page) update({opage: String(data.page)});
  }, [data, page, update]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const month = data ? new Date(`${data.period}-01T00:00:00Z`).toLocaleDateString('en-US', {month: 'long', timeZone: 'UTC'}) : '';

  return (
    <Card pad={false}>
      <div className="px-3">
        <Tabs
          value={filter}
          onChange={(v) => update({ofilter: v, opage: null})}
          tabs={[
            {value: 'all', label: 'All', count: data?.counts.all},
            {value: 'active', label: 'Active', count: data?.counts.active},
            {value: 'near', label: 'Near Limit', count: data?.counts.near},
            {value: 'over', label: 'Limit Reached', count: data?.counts.over},
            {value: 'custom', label: 'Custom', count: data?.counts.custom},
            {value: 'off', label: 'Off', count: data?.counts.off},
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <Input icon={<Search size={15} />} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search offices" className="w-full sm:w-72" aria-label="Search offices" />
        {text && (
          <IconButton label="Clear search" onClick={() => setText('')}>
            <X size={16} />
          </IconButton>
        )}
        <span className="text-xs text-fg-subtle">{month}</span>
        <Select value={sort} onChange={(v) => update({osort: v, opage: null})} options={[...SORTS]} label="Sort" className="ml-auto w-48" />
      </div>

      {filter === 'off' && data && data.total > 0 && <div className="border-b border-line bg-surface-2/60 px-5 py-2.5 text-[13px] text-fg-muted">Turned off by the owner, or limit set to $0.</div>}

      {error && !data ? (
        <Empty icon={<AlertTriangle size={18} />} title="Could not load the offices" body={error.message} />
      ) : !data ? (
        <div className="space-y-2 p-4">
          {Array.from({length: 6}, (_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-lg bg-surface-2" />
          ))}
        </div>
      ) : data.rows.length === 0 ? (
        <Empty
          icon={<Building2 size={18} />}
          title={q ? 'No office matches' : filter === 'over' ? 'No office has reached its limit' : filter === 'near' ? 'No office is near its limit' : 'No offices here'}
        />
      ) : (
        <div className={cx('overflow-x-auto', loading && 'opacity-60')}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2.5 pl-5 font-medium">Office</th>
                <th className="px-3 text-right font-medium">Spent</th>
                <th className="px-3 text-right font-medium">Limit</th>
                <th className="px-3 text-right font-medium">Used</th>
                <th className="hidden px-3 text-right font-medium lg:table-cell">Requests</th>
                <th className="hidden px-3 text-right font-medium lg:table-cell">People</th>
                <th className="hidden px-3 font-medium xl:table-cell">Last used</th>
                <th className="pr-4" />
              </tr>
            </thead>
            <tbody>
              {data.rows.map((o) => (
                <tr key={o.id} className="border-t border-line/70 transition-colors hover:bg-surface-2">
                  <td className="py-3 pl-5">
                    <Link to={`/organizations/${o.id}`} className="font-medium text-fg hover:underline">
                      {o.name}
                    </Link>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
                      {o.plan}
                      {!o.officeEnabled && <Badge tone="neutral">Off by owner</Badge>}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right font-medium text-fg tnum">{usd(o.usedMicros)}</td>
                  <td className="px-3 py-3 text-right">
                    <div className="text-fg tnum">{usd(o.budgetMicros)}</div>
                    <div className="text-[11px] text-fg-subtle" title={BUDGET_SOURCE[o.budgetSource].explain}>
                      {BUDGET_SOURCE[o.budgetSource].label}
                    </div>
                  </td>
                  <td className={cx('px-3 py-3 text-right font-medium tnum', tone(o) === 'bad' ? 'text-bad-ink' : tone(o) === 'warn' ? 'text-warn-ink' : 'text-good-ink')}>
                    {o.budgetMicros === 0 ? 'No limit' : o.share === null ? '—' : pct(Math.min(o.share, 999), 0)}
                  </td>
                  <td className="hidden px-3 py-3 text-right text-fg-body tnum lg:table-cell">{num(o.requests)}</td>
                  <td className="hidden px-3 py-3 text-right text-fg-body tnum lg:table-cell">{num(o.users)}</td>
                  <td className="hidden px-3 py-3 whitespace-nowrap text-fg-muted xl:table-cell" title={o.lastUsedAt ? dateTime(o.lastUsedAt) : undefined}>
                    {o.lastUsedAt ? timeAgo(o.lastUsedAt) : 'Never'}
                  </td>
                  <td className="py-3 pr-4 text-right">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(o)}>
                      Set Limit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-xs text-fg-subtle">
          <span>
            {num((data.page - 1) * data.pageSize + 1)}–{num(Math.min(data.page * data.pageSize, data.total))} of {num(data.total)}
          </span>
          <Pager page={data.page} pages={pages} go={(p) => update({opage: String(p)})} />
        </div>
      )}

      <BudgetModal
        org={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void reload();
        }}
      />
    </Card>
  );
};

/** Staff's own monthly limit for one office, or back to the default. */
const BudgetModal = ({org, onClose, onSaved}: {org: AiOrgRow | null; onClose: () => void; onSaved: () => void}) => {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setText(org?.adminBudgetMicros != null ? String(org.adminBudgetMicros / 1_000_000) : '');
    setErr(null);
  }, [org]);

  const save = async (value: number | null) => {
    if (!org) return;
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 100_000)) return setErr('Enter $0 to $100,000.');
    setBusy(true);
    try {
      await aiApi.setOrgBudget(org.id, value);
      toast(value === null ? `${org.name} is back on the default limit` : `${org.name}: ${usd(value * 1_000_000)} a month`);
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not save the limit.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={org !== null}
      onClose={onClose}
      title={org ? `Monthly limit · ${org.name}` : ''}
      footer={
        <>
          {org?.adminBudgetMicros != null && (
            <Button variant="ghost" onClick={() => void save(null)} disabled={busy} className="mr-auto">
              Reset to {usd(org.planBudgetMicros)}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={text.trim() === ''} onClick={() => void save(Number(text))}>
            Save
          </Button>
        </>
      }
    >
      {org && (
        <div className="space-y-3">
          {err && <Notice tone="bad">{err}</Notice>}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-line px-3 py-2">
              <div className="text-xs text-fg-subtle">Spent this month</div>
              <div className="font-semibold text-fg tnum">{usd(org.usedMicros)}</div>
            </div>
            <div className="rounded-lg border border-line px-3 py-2">
              <div className="text-xs text-fg-subtle">Default limit</div>
              <div className="font-semibold text-fg tnum">{usd(org.planBudgetMicros)}</div>
            </div>
          </div>
          <label className="block">
            <span className="text-[13px] font-medium text-fg">New monthly limit</span>
            <Input icon={<span className="text-xs">$</span>} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. 250" className="mt-1" autoFocus />
          </label>
          <p className="text-xs text-fg-subtle">
            Applies from this month. $0 turns it off for this office.
            {org.officeLimitMicros !== null && ` The owner’s ${usd(org.officeLimitMicros)} limit applies if lower.`}
          </p>
        </div>
      )}
    </Modal>
  );
};
