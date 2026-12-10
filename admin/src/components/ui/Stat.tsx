import {ArrowDownRight, ArrowUpRight} from 'lucide-react';
import type {ReactNode} from 'react';
import {cx} from '@/lib/format';
import {Sparkline} from '../charts';

/**
 * A headline number. `delta` is percent change; `goodWhen` says which way is
 * good, so churn going down reads green. Arrow + sign carry direction, not
 * colour alone.
 */
export const Stat = ({
  label,
  value,
  delta,
  goodWhen = 'up',
  hint,
  icon,
  spark,
  className,
}: {
  label: string;
  value: ReactNode;
  delta?: number;
  goodWhen?: 'up' | 'down';
  hint?: string;
  icon?: ReactNode;
  spark?: number[];
  className?: string;
}) => {
  const up = (delta ?? 0) >= 0;
  const good = goodWhen === 'up' ? up : !up;
  return (
    <div className={cx('anim-rise rounded-xl border border-line bg-surface p-4 shadow-card', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-fg-muted">{label}</span>
        {icon && <span className="flex size-7 items-center justify-center rounded-lg bg-surface-3 text-fg-muted">{icon}</span>}
      </div>
      <div className="mt-2 flex items-end justify-between gap-2">
        <div>
          <div className="text-[26px] leading-none font-bold tracking-tight text-fg">{value}</div>
          <div className="mt-2 flex items-center gap-1.5 text-xs">
            {delta !== undefined && (
              <span className={cx('inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-semibold tnum', good ? 'bg-good-soft text-good-ink' : 'bg-bad-soft text-bad-ink')}>
                {up ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                {up ? '+' : '−'}
                {Math.abs(delta).toFixed(1)}%
              </span>
            )}
            {hint && <span className="text-fg-subtle">{hint}</span>}
          </div>
        </div>
        {spark && <Sparkline values={spark} color={good ? 'var(--brand-500)' : 'var(--bad)'} />}
      </div>
    </div>
  );
};
