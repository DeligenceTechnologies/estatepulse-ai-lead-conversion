import {ExternalLink, RefreshCw} from 'lucide-react';
import {Card, CopyButton, IconButton, StatusPill} from '@/components/ui';
import {cx, money, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {PAYMENT_METHOD, phone, type TelnyxAccount} from '@/lib/telnyx';
import {Notice} from './NangoForms';

const PORTAL = 'https://portal.telnyx.com/';

/** RealtyVA's own Telnyx account (the homepage demo calls): which one, its balance. Read only: funds are added in the Telnyx portal. */
export const TelnyxAccountCard = () => {
  const {data, error, loading, reload} = useApiGet<TelnyxAccount>('/admin/telnyx', 'Could not read the Telnyx account.');

  if (!data) return <Card className="mb-4">{error ? <Notice tone="bad">{error.message}</Notice> : <div className="h-36 animate-pulse rounded-lg bg-surface-2" />}</Card>;

  const b = data.balance;
  const low = !!b && b.balance < data.lowBalance;
  const empty = !!b && b.balance <= 0;
  const ar = data.autoRecharge;
  const demo = data.numbers.find((n) => n.demo);

  return (
    <Card className="mb-4" pad={false}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-fg">Telnyx Account</h2>
            {!data.configured ? (
              <StatusPill tone="bad">Not Set</StatusPill>
            ) : data.errors.length && !b ? (
              <StatusPill tone="bad">Unreachable</StatusPill>
            ) : (
              <StatusPill tone="good">Connected</StatusPill>
            )}
          </div>
          <p className="mt-0.5 text-[13px] text-fg-muted">Pays for the homepage demo calls</p>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="hidden text-xs text-fg-subtle sm:inline">Checked {timeAgo(data.checkedAt)}</span>
          <IconButton label="Check again" onClick={() => void reload()}>
            <RefreshCw size={15} className={cx(loading && 'animate-spin')} />
          </IconButton>
          <a href={PORTAL} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-fg-muted hover:bg-surface-3 hover:text-fg">
            Telnyx Portal <ExternalLink size={13} />
          </a>
        </div>
      </div>

      {!data.configured ? (
        <div className="p-5">
          <Notice tone="warn">DEMO_TELNYX_API_KEY is not set on the server, so the homepage demo cannot call anyone.</Notice>
        </div>
      ) : (
        <div className="grid gap-0 lg:grid-cols-[1.1fr_1fr]">
          {/* Balance */}
          <div className="border-line p-5 lg:border-r">
            <div className="text-xs font-medium text-fg-subtle uppercase">Balance</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-3">
              <span className={cx('text-4xl font-semibold tracking-tight tnum', empty ? 'text-bad-ink' : low ? 'text-warn-ink' : 'text-fg')}>{b ? money(b.balance, 2) : '—'}</span>
              {b && (empty ? <StatusPill tone="bad">Empty</StatusPill> : low ? <StatusPill tone="warn">Low</StatusPill> : <StatusPill tone="good">Healthy</StatusPill>)}
            </div>
            {b && (
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-fg-muted">
                {b.available !== null && (
                  <span>
                    Available <b className="font-medium text-fg tnum">{money(b.available, 2)}</b>
                  </span>
                )}
                {!!b.creditLimit && (
                  <span>
                    Credit limit <b className="font-medium text-fg tnum">{money(b.creditLimit, 2)}</b>
                  </span>
                )}
                {!!b.pending && (
                  <span>
                    Pending <b className="font-medium text-fg tnum">{money(b.pending, 2)}</b>
                  </span>
                )}
              </div>
            )}
            {(empty || low) && (
              <div className="mt-3">
                <Notice tone={empty ? 'bad' : 'warn'}>
                  {empty ? 'Telnyx stops the demo calls at $0.' : `Under ${money(data.lowBalance)}: the demo calls may stop soon.`}
                  {' Add funds in the Telnyx portal.'}
                </Notice>
              </div>
            )}

            <div className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2.5 text-[13px]">
              <span className="text-fg-muted">Auto recharge</span>
              {!ar ? (
                <span className="text-fg-subtle">Unknown</span>
              ) : ar.enabled ? (
                <span className="text-right text-fg">
                  <b className="font-medium">On</b>: adds {money(ar.amount, 2)} below {money(ar.threshold, 2)}
                </span>
              ) : (
                <span className="font-medium text-fg-subtle">Off</span>
              )}
            </div>
          </div>

          {/* Which account */}
          <div className="border-t border-line p-5 lg:border-t-0">
            <div className="text-xs font-medium text-fg-subtle uppercase">Connected account</div>
            <dl className="mt-2 text-sm">
              <Row k="Account">
                {data.email ? (
                  <span className="flex items-center gap-1">
                    <span className="truncate">{data.email}</span>
                    <CopyButton value={data.email} label="Account email" />
                  </span>
                ) : (
                  '—'
                )}
              </Row>
              <Row k="API key">{data.keyEnding ? <span className="font-mono text-xs">••••{data.keyEnding}</span> : '—'}</Row>
              <Row k="Demo calls from">
                {data.fromNumber ? (
                  <span className="flex items-center gap-1">
                    <span className="tnum">{phone(data.fromNumber)}</span>
                    <CopyButton value={data.fromNumber} label="Number" />
                  </span>
                ) : (
                  '—'
                )}
              </Row>
              {ar?.method && <Row k="Pays with">{PAYMENT_METHOD[ar.method] ?? ar.method}</Row>}
            </dl>
            {data.fromNumber && !demo && data.numbers.length > 0 && (
              <div className="mt-2">
                <Notice tone="warn">{phone(data.fromNumber)} is not a number on this Telnyx account.</Notice>
              </div>
            )}

            {data.numbers.length > 0 && (
              <>
                <div className="mt-4 mb-1.5 text-xs font-medium text-fg-subtle uppercase">Numbers ({data.numbers.length})</div>
                <table className="w-full text-[13px]">
                  <tbody>
                    {data.numbers.map((n) => (
                      <tr key={n.number} className="border-t border-line/70">
                        <td className="py-2 font-medium whitespace-nowrap text-fg tnum">{phone(n.number)}</td>
                        <td className="px-2 py-2 text-fg-muted">{n.demo ? <span className="font-medium text-brand-600">Demo</span> : (n.connection ?? 'Not in use')}</td>
                        <td className="py-2 text-right">
                          <StatusPill tone={n.status === 'active' ? 'good' : 'warn'}>{n.status === 'active' ? 'Active' : n.status}</StatusPill>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {data.errors.length > 0 && (
              <div className="mt-3">
                <Notice tone="warn">{data.errors.join(' · ')}</Notice>
              </div>
            )}
          </div>
        </div>
      )}
    </Card>
  );
};

const Row = ({k, children}: {k: string; children: React.ReactNode}) => (
  <div className="flex items-center justify-between gap-4 border-b border-line/70 py-2 last:border-0">
    <dt className="shrink-0 text-[13px] text-fg-subtle">{k}</dt>
    <dd className="min-w-0 text-right text-fg">{children}</dd>
  </div>
);
