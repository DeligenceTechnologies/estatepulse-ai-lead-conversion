import {Mail, MessageSquare, Phone, PhoneOff, Reply} from 'lucide-react';
import {useMemo} from 'react';
import {BarChart, BarList, Heatmap, Legend, LineChart, type Series} from '@/components/charts';
import {Card, CardHeader, PageHeader, StatusPill} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {messagingDaily, organizations} from '@/data/seed';
import {compact, num, pct, shortDate} from '@/lib/format';

const SMS: Series[] = [
  {key: 'smsDelivered', label: 'Delivered', color: 'var(--s1)'},
  {key: 'smsFailed', label: 'Failed', color: 'var(--s8)'},
];
const CHANNELS: Series[] = [
  {key: 'calls', label: 'Calls', color: 'var(--s3)'},
  {key: 'emails', label: 'Emails (SES)', color: 'var(--s7)'},
];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const CARRIERS = [
  {carrier: 'T-Mobile', code: '30007', reason: 'Carrier filtered as spam', count: 412, trend: 'up'},
  {carrier: 'Verizon', code: '30003', reason: 'Handset unreachable', count: 188, trend: 'flat'},
  {carrier: 'AT&T', code: '30005', reason: 'Unknown destination', count: 141, trend: 'down'},
  {carrier: 'Any', code: '21610', reason: 'Recipient opted out (STOP)', count: 96, trend: 'flat'},
];

export const Messaging = () => {
  const sum = (k: keyof (typeof messagingDaily)[number]) => messagingDaily.reduce((n, d) => n + Number(d[k]), 0);
  const sent = sum('smsSent');
  const delivered = sum('smsDelivered');
  const replies = sum('replies');
  const minutes = sum('callMinutes');
  const optOuts = sum('optOuts');

  const heat = useMemo(
    () =>
      DAYS.map((_, d) =>
        Array.from({length: 24}, (_, h) => {
          const day = d < 5 ? 1 : 0.62;
          const curve = Math.exp(-((h - 11) ** 2) / 18) + 0.8 * Math.exp(-((h - 18.5) ** 2) / 8) + 0.05;
          return Math.round(curve * day * 420 * (0.85 + (((d + 3) * (h + 7) * 37) % 17) / 55));
        }),
      ),
    [],
  );

  const topOrgs = [...organizations].sort((a, b) => b.smsThisMonth - a.smsThisMonth).slice(0, 7).map((o) => ({label: o.name, value: o.smsThisMonth}));

  return (
    <>
      <PageHeader title="SMS & Calls" sub="Telnyx messaging and voice, plus SES email — last 30 days." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="SMS sent" value={compact(sent)} delta={11.2} icon={<MessageSquare size={15} />} spark={messagingDaily.map((d) => d.smsSent)} />
        <Stat label="Delivery rate" value={pct((delivered / sent) * 100)} delta={0.4} />
        <Stat label="Reply rate" value={pct((replies / sent) * 100)} delta={1.3} icon={<Reply size={15} />} />
        <Stat label="Call minutes" value={compact(minutes)} delta={7.9} icon={<Phone size={15} />} spark={messagingDaily.map((d) => d.callMinutes)} />
        <Stat label="Opt-outs" value={num(optOuts)} delta={-4.2} goodWhen="down" icon={<PhoneOff size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="SMS per day" sub="Delivered vs failed" right={<Legend series={SMS} />} />
          <BarChart data={messagingDaily} x="date" series={SMS} xFmt={shortDate} fmt={compact} height={240} />
        </Card>
        <Card>
          <CardHeader title="Calls and email per day" right={<Legend series={CHANNELS} />} />
          <LineChart data={messagingDaily} x="date" series={CHANNELS} xFmt={shortDate} fmt={compact} height={240} />
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="When leads reply" sub="Inbound SMS by weekday and hour (lead's local time)" />
          <Heatmap grid={heat} rows={DAYS} fmt={(v) => `${num(v)} replies`} />
          <div className="mt-3 flex items-center gap-2 text-[11px] text-fg-subtle">
            Fewer
            <div className="h-2 w-28 rounded-full" style={{background: 'linear-gradient(90deg, color-mix(in oklch, var(--brand-500) 8%, var(--surface-3)), var(--brand-500))'}} />
            More
          </div>
        </Card>
        <Card>
          <CardHeader title="Top senders" sub="SMS this month" />
          <BarList items={topOrgs} fmt={num} />
        </Card>
      </div>

      <Card pad={false} className="mt-4">
        <div className="px-5 pt-5 pb-3">
          <h2 className="text-[15px] font-semibold text-fg">Delivery failures by carrier</h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">Telnyx error codes, last 7 days</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-line text-left text-xs text-fg-subtle uppercase">
                <th className="px-5 py-2 font-medium">Carrier</th>
                <th className="px-4 py-2 font-medium">Code</th>
                <th className="px-4 py-2 font-medium">Reason</th>
                <th className="px-4 py-2 text-right font-medium">Messages</th>
                <th className="px-5 py-2 font-medium">Trend</th>
              </tr>
            </thead>
            <tbody>
              {CARRIERS.map((c) => (
                <tr key={c.code} className="border-b border-line/70 last:border-0">
                  <td className="px-5 py-3 font-medium text-fg">{c.carrier}</td>
                  <td className="px-4 font-mono text-xs text-fg-muted">{c.code}</td>
                  <td className="px-4 text-fg-body">{c.reason}</td>
                  <td className="px-4 text-right text-fg tnum">{num(c.count)}</td>
                  <td className="px-5">{c.trend === 'up' ? <StatusPill tone="bad">Rising</StatusPill> : c.trend === 'down' ? <StatusPill tone="good">Falling</StatusPill> : <StatusPill tone="neutral">Flat</StatusPill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-fg-subtle">
          <Mail size={13} /> SES bounce rate 0.4% · complaint rate 0.02% — within AWS limits.
        </div>
      </Card>
    </>
  );
};
