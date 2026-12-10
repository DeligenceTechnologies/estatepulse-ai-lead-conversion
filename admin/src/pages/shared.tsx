import {Flame, Snowflake, Sun} from 'lucide-react';
import type {ReactNode} from 'react';
import {Badge, StatusPill} from '@/components/ui';
import {PLANS, type HealthState, type InvoiceStatus, type LeadStatus, type OrgStatus, type Plan, type Priority, type Temperature, type TicketStatus, type UserStatus, LEAD_STATUSES} from '@/data/seed';
import {cx} from '@/lib/format';

export const PlanBadge = ({plan}: {plan: Plan}) => (
  <Badge tone={plan === 'BUSINESS' ? 'brand' : plan === 'PROFESSIONAL' ? 'info' : 'neutral'} className={plan === 'FREE' ? 'opacity-80' : ''}>
    {PLANS[plan].name}
  </Badge>
);

export const OrgStatusPill = ({status}: {status: OrgStatus}) => {
  const m: Record<OrgStatus, ['good' | 'warn' | 'bad' | 'info' | 'neutral', string]> = {
    active: ['good', 'Active'],
    trialing: ['info', 'Trial'],
    past_due: ['bad', 'Past due'],
    canceled: ['neutral', 'Canceled'],
    suspended: ['warn', 'Suspended'],
  };
  return <StatusPill tone={m[status][0]}>{m[status][1]}</StatusPill>;
};

export const UserStatusPill = ({status}: {status: UserStatus}) =>
  status === 'active' ? <StatusPill tone="good">Active</StatusPill> : status === 'invited' ? <StatusPill tone="info">Invited</StatusPill> : <StatusPill tone="warn">Suspended</StatusPill>;

export const HealthPill = ({state}: {state: HealthState}) =>
  state === 'operational' ? <StatusPill tone="good">Operational</StatusPill> : state === 'degraded' ? <StatusPill tone="warn">Degraded</StatusPill> : <StatusPill tone="bad">Outage</StatusPill>;

export const InvoicePill = ({status}: {status: InvoiceStatus}) =>
  status === 'paid' ? <StatusPill tone="good">Paid</StatusPill> : status === 'open' ? <StatusPill tone="info">Open</StatusPill> : status === 'failed' ? <StatusPill tone="bad">Failed</StatusPill> : <StatusPill tone="neutral">Refunded</StatusPill>;

export const TicketPill = ({status}: {status: TicketStatus}) =>
  status === 'open' ? <StatusPill tone="info">Open</StatusPill> : status === 'pending' ? <StatusPill tone="warn">Pending</StatusPill> : <StatusPill tone="good">Resolved</StatusPill>;

export const PriorityBadge = ({p}: {p: Priority}) => (
  <Badge tone={p === 'urgent' ? 'bad' : p === 'high' ? 'warn' : 'neutral'} dot>
    {p[0].toUpperCase() + p.slice(1)}
  </Badge>
);

const LEAD_TONE: Record<LeadStatus, 'good' | 'warn' | 'bad' | 'info' | 'brand' | 'neutral'> = {
  new: 'info',
  contacting: 'neutral',
  engaged: 'brand',
  follow_up: 'warn',
  interested: 'brand',
  appointment_booked: 'good',
  closed: 'good',
  not_interested: 'neutral',
  unresponsive: 'neutral',
};
export const LeadStatusBadge = ({status}: {status: LeadStatus}) => <Badge tone={LEAD_TONE[status]}>{LEAD_STATUSES.find((s) => s.key === status)?.label}</Badge>;

export const TempBadge = ({t}: {t: Temperature}) => {
  const Icon = t === 'hot' ? Flame : t === 'warm' ? Sun : Snowflake;
  return (
    <span className={cx('inline-flex items-center gap-1 text-xs font-medium', t === 'hot' ? 'text-bad-ink' : t === 'warm' ? 'text-warn-ink' : 'text-info-ink')}>
      <Icon size={13} />
      {t[0].toUpperCase() + t.slice(1)}
    </span>
  );
};

/** 0–100 score with a small meter; the number is always printed. */
export const Score = ({value}: {value: number}) => (
  <div className="flex items-center gap-2">
    <div className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-3">
      <div className={cx('h-full rounded-full', value >= 70 ? 'bg-good' : value >= 45 ? 'bg-warn' : 'bg-bad')} style={{width: `${value}%`}} />
    </div>
    <span className="text-xs text-fg tnum">{value}</span>
  </div>
);

export const FilterBar = ({children}: {children: ReactNode}) => <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">{children}</div>;
