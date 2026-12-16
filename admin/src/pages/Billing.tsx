import {CreditCard, FileText, Receipt, TrendingUp} from 'lucide-react';
import {Card, PageHeader} from '@/components/ui';

const PLANNED = [
  {icon: <TrendingUp size={16} />, title: 'Revenue', body: 'MRR, growth and churn'},
  {icon: <CreditCard size={16} />, title: 'Subscriptions', body: 'Plan and status for every organization'},
  {icon: <Receipt size={16} />, title: 'Payments', body: 'Failed payments and retries'},
  {icon: <FileText size={16} />, title: 'Invoices', body: 'Every invoice from Stripe'},
];

/** Billing is not built in the console yet: nothing here pretends to be real data. */
export const Billing = () => (
  <>
    <PageHeader title="Billing" />
    <Card className="flex flex-col items-center px-6 py-14 text-center">
      <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-ink">
        <CreditCard size={22} />
      </span>
      <span className="mt-4 rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-fg-muted">Coming soon</span>
      <h2 className="mt-3 text-lg font-semibold text-fg">Billing is on the way</h2>
      <p className="mt-1 max-w-md text-sm text-fg-muted">Revenue, subscriptions and invoices will show here once billing is connected.</p>
      <div className="mt-8 grid w-full max-w-3xl gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {PLANNED.map((p) => (
          <div key={p.title} className="rounded-xl border border-dashed border-line p-4 text-left">
            <span className="text-fg-subtle">{p.icon}</span>
            <div className="mt-2 text-sm font-medium text-fg">{p.title}</div>
            <div className="mt-0.5 text-xs text-fg-subtle">{p.body}</div>
          </div>
        ))}
      </div>
    </Card>
  </>
);
