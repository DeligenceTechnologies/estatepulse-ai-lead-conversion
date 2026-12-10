import {Bot, CheckCheck, DollarSign, Gauge, ThumbsDown, ThumbsUp, Zap} from 'lucide-react';
import {BarChart, BarList, Legend, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Badge, Card, CardHeader, PageHeader, Progress} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {aiDaily, organizations} from '@/data/seed';
import {compact, money, num, pct, shortDate} from '@/lib/format';

const TOKENS: Series[] = [
  {key: 'claudeTokens', label: 'Claude', color: 'var(--s1)'},
  {key: 'openaiTokens', label: 'OpenAI', color: 'var(--s2)'},
];

const TOOLS = [
  {label: 'lead_search', value: 41_280},
  {label: 'lead_update_status', value: 22_904},
  {label: 'sms_send', value: 18_377},
  {label: 'calendar_book', value: 9_812},
  {label: 'email_send (approval)', value: 6_140},
  {label: 'crm_hubspot_upsert', value: 4_455},
  {label: 'sheet_import_preview', value: 2_031},
];

export const AiUsage = () => {
  const s = <K extends keyof (typeof aiDaily)[number]>(k: K) => aiDaily.reduce((n, d) => n + Number(d[k]), 0);
  const convos = s('conversations');
  const cost = s('cost');
  const tokens = s('claudeTokens') + s('openaiTokens');
  const approvals = s('approvals');
  const p95 = Math.round(aiDaily.slice(-7).reduce((n, d) => n + d.p95, 0) / 7);
  const heavy = [...organizations].sort((a, b) => b.aiCreditsUsed / b.aiCreditsLimit - a.aiCreditsUsed / a.aiCreditsLimit).slice(0, 6);

  return (
    <>
      <PageHeader title="AI usage" sub="Ask RealtyVA assistant and the lead-reply agent — last 30 days." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Conversations" value={compact(convos)} delta={18.2} icon={<Bot size={15} />} spark={aiDaily.map((d) => d.conversations)} />
        <Stat label="Tokens" value={compact(tokens)} delta={14.9} icon={<Zap size={15} />} />
        <Stat label="Model spend" value={money(cost)} delta={9.4} goodWhen="down" icon={<DollarSign size={15} />} spark={aiDaily.map((d) => d.cost)} />
        <Stat label="Cost / conversation" value={money(cost / convos, 3)} delta={-7.6} goodWhen="down" />
        <Stat label="p95 response" value={`${(p95 / 1000).toFixed(1)}s`} delta={-3.1} goodWhen="down" icon={<Gauge size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Tokens per day" sub="By provider (AI_PROVIDER per environment)" right={<Legend series={TOKENS} />} />
          <BarChart data={aiDaily} x="date" series={TOKENS} xFmt={shortDate} fmt={compact} height={250} />
        </Card>
        <Card>
          <CardHeader title="Answer quality" sub="Thumbs on assistant replies" />
          <SegmentBar
            items={[
              {label: 'Helpful', value: 8_412, color: 'var(--s3)'},
              {label: 'Not helpful', value: 641, color: 'var(--s8)'},
              {label: 'No rating', value: 31_920, color: 'var(--axis)'},
            ]}
          />
          <div className="mt-5 flex gap-3 border-t border-line pt-4">
            <div className="flex-1 rounded-lg bg-surface-2 p-3">
              <ThumbsUp size={15} className="text-good-ink" />
              <div className="mt-1.5 text-lg font-bold text-fg">92.9%</div>
              <div className="text-xs text-fg-subtle">of rated replies</div>
            </div>
            <div className="flex-1 rounded-lg bg-surface-2 p-3">
              <CheckCheck size={15} className="text-info-ink" />
              <div className="mt-1.5 text-lg font-bold text-fg">{pct(87.3)}</div>
              <div className="text-xs text-fg-subtle">approvals accepted ({compact(approvals)})</div>
            </div>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader title="Tool calls" sub="What the assistant does most" />
          <BarList items={TOOLS} fmt={compact} color="var(--s7)" />
        </Card>
        <Card>
          <CardHeader title="Spend per day" sub="USD, both providers" />
          <LineChart data={aiDaily} x="date" series={[{key: 'cost', label: 'Spend', color: 'var(--brand-500)'}]} area xFmt={shortDate} fmt={(v) => `$${v.toFixed(0)}`} height={230} />
        </Card>
        <Card>
          <CardHeader title="Closest to credit limit" sub="This billing month" />
          <ul className="space-y-3.5">
            {heavy.map((o) => {
              const p = (o.aiCreditsUsed / o.aiCreditsLimit) * 100;
              return (
                <li key={o.id}>
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-[13px]">
                    <span className="truncate text-fg-body">{o.name}</span>
                    <span className="flex items-center gap-2">
                      {p >= 100 && <Badge tone="bad">Over</Badge>}
                      <span className="text-fg tnum">{Math.round(p)}%</span>
                    </span>
                  </div>
                  <Progress value={o.aiCreditsUsed} max={o.aiCreditsLimit} />
                  <div className="mt-1 text-[11px] text-fg-subtle tnum">
                    {num(o.aiCreditsUsed)} / {num(o.aiCreditsLimit)} credits
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Recent negative feedback" sub="Rated “not helpful” — review and tune prompts" />
        <ul className="divide-y divide-line">
          {[
            ['Summarise my hot leads from this week', 'Listed 3 leads but missed two that came in from Google Forms.', 'Harbor Point Realty'],
            ['Text David that the showing moved to 4pm', 'Asked for approval twice for the same message.', 'Summit Key Homes'],
            ['Which agent has the best reply rate?', 'Answered with lead counts instead of reply rate.', 'Oakline Realty Group'],
          ].map(([prompt, note, org]) => (
            <li key={prompt} className="flex gap-3 py-3">
              <ThumbsDown size={15} className="mt-0.5 shrink-0 text-bad-ink" />
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg">“{prompt}”</div>
                <div className="text-[13px] text-fg-muted">{note}</div>
                <div className="mt-0.5 text-xs text-fg-subtle">{org}</div>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
};
