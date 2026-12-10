import {Download} from 'lucide-react';
import {BarChart, BarList, Legend, type Series} from '@/components/charts';
import {Button, Card, CardHeader, PageHeader} from '@/components/ui';
import {signupsDaily} from '@/data/seed';
import {downloadCsv, shortDate} from '@/lib/format';

const COHORTS = [
  ['Jul 2026', 14, [100, 86, 79, 74, 71, 69]],
  ['Aug 2026', 17, [100, 88, 81, 77, 75]],
  ['Sep 2026', 12, [100, 83, 75, 72]],
  ['Oct 2026', 21, [100, 90, 85]],
  ['Nov 2026', 19, [100, 89]],
  ['Dec 2026', 8, [100]],
] as const;

const FUNNEL = [
  ['Visited pricing', 9_840],
  ['Started signup', 2_310],
  ['Connected a lead source', 1_284],
  ['First AI reply sent', 1_102],
  ['Started paid plan', 312],
] as const;

const CHURN = [
  {label: 'Too expensive for team size', value: 9},
  {label: 'Switched to another CRM', value: 6},
  {label: 'Not enough leads to justify', value: 5},
  {label: 'Missing integration', value: 4},
  {label: 'Brokerage closed / merged', value: 2},
];

const SIGNUPS: Series[] = [
  {key: 'signups', label: 'Paid signups', color: 'var(--s1)'},
  {key: 'trials', label: 'Trials started', color: 'var(--s3)'},
];

export const Reports = () => (
  <>
    <PageHeader
      title="Reports"
      sub="Retention, activation and churn."
      actions={
        <Button icon={<Download size={15} />} onClick={() => downloadCsv('cohorts.csv', COHORTS.map(([m, n, r]) => ({cohort: m, brokerages: n, retention: r.join(' / ')})))}>
          Export
        </Button>
      }
    />
    <Card>
      <CardHeader title="Logo retention by signup cohort" sub="Share of brokerages still paying, by month since signup" />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-separate border-spacing-[3px] text-sm">
          <thead>
            <tr className="text-xs text-fg-subtle">
              <th className="text-left font-medium">Cohort</th>
              <th className="text-right font-medium">Size</th>
              {Array.from({length: 6}, (_, i) => (
                <th key={i} className="font-medium">
                  M{i}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {COHORTS.map(([m, n, r]) => (
              <tr key={m}>
                <td className="pr-3 whitespace-nowrap text-fg">{m}</td>
                <td className="pr-3 text-right text-fg-muted tnum">{n}</td>
                {Array.from({length: 6}, (_, i) => {
                  const v = r[i];
                  return (
                    <td key={i} className="h-10 rounded-md text-center text-xs font-medium tnum" style={v === undefined ? {} : {background: `color-mix(in oklch, var(--brand-600) ${Math.round(((v - 60) / 40) * 85 + 10)}%, var(--surface-3))`, color: v > 80 ? '#fff' : 'var(--fg)'}}>
                      {v === undefined ? '' : `${v}%`}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>

    <div className="mt-4 grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title="Activation funnel" sub="Last 90 days" />
        <ul className="space-y-3">
          {FUNNEL.map(([label, v], i) => (
            <li key={label}>
              <div className="mb-1 flex justify-between text-[13px]">
                <span className="text-fg-body">{label}</span>
                <span className="text-fg tnum">
                  {v.toLocaleString()}
                  {i > 0 && <span className="ml-2 text-fg-subtle">{Math.round((v / FUNNEL[i - 1][1]) * 100)}% of previous</span>}
                </span>
              </div>
              <div className="h-7 overflow-hidden rounded-md bg-surface-3">
                <div className="h-full rounded-md" style={{width: `${(v / FUNNEL[0][1]) * 100}%`, background: `color-mix(in oklch, var(--s1) ${100 - i * 14}%, var(--surface-3))`}} />
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Why brokerages churned" sub="Exit survey, last 6 months (26 responses)" />
        <BarList items={CHURN} color="var(--s8)" />
      </Card>
    </div>

    <Card className="mt-4">
      <CardHeader title="Signups per day" sub="Last 30 days" right={<Legend series={SIGNUPS} />} />
      <BarChart data={signupsDaily} x="date" series={SIGNUPS} xFmt={shortDate} height={220} />
    </Card>
  </>
);
