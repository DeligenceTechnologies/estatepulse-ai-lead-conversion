import {useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {cx} from '@/lib/format';

/*
 * Hand-rolled SVG charts. Rules they follow: one y-axis, 2px lines, thin bars
 * with rounded data-ends on the baseline, 2px surface gaps between stacked
 * segments, recessive grid, a hover tooltip on every plot, a legend for two or
 * more series, and text always in text inks (colour marks carry identity).
 */

export interface Series {
  key: string;
  label: string;
  color: string;
}

const useWidth = <T extends HTMLElement>() => {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
};

/** Round axis: a nice step (1, 2, 2.5, 5 × 10^n) and a max that is a whole number of steps. */
const niceScale = (v: number, count = 4) => {
  if (v <= 0) return {max: 1, ticks: [0, 1]};
  const raw = v / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((x) => raw / p <= x) ?? 10) * p;
  const n = Math.ceil(v / step);
  return {max: n * step, ticks: Array.from({length: n + 1}, (_, i) => i * step)};
};

/** Label every `every`th point, plus the last one when it is not crowding its neighbour. */
const showX = (i: number, len: number, every: number) => (i % every === 0 ? !(i !== len - 1 && len - 1 - i < every * 0.6) : i === len - 1);

export const Legend = ({series, className}: {series: Series[]; className?: string}) => (
  <ul className={cx('flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-fg-muted', className)}>
    {series.map((s) => (
      <li key={s.key} className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-[3px]" style={{background: s.color}} />
        {s.label}
      </li>
    ))}
  </ul>
);

const Tooltip = ({x, y, w, children}: {x: number; y: number; w: number; children: ReactNode}) => {
  const left = x > w - 190 ? x - 180 : x + 14;
  return (
    <div className="pointer-events-none absolute z-10 min-w-40 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-2xl" style={{left, top: Math.max(0, y)}}>
      {children}
    </div>
  );
};

const TipRow = ({color, label, value, strong}: {color?: string; label: string; value: string; strong?: boolean}) => (
  <div className={cx('flex items-center justify-between gap-4 py-0.5', strong && 'mt-1 border-t border-line pt-1.5 font-semibold text-fg')}>
    <span className="flex items-center gap-1.5 text-fg-muted">
      {color && <span className="size-2 rounded-[2px]" style={{background: color}} />}
      {label}
    </span>
    <span className="text-fg tnum">{value}</span>
  </div>
);

type Row = Record<string, number | string | null>;

/** A point's value, or null when it has none (a gap: the line breaks there instead of dropping to 0). */
const val = (v: number | string | null | undefined) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/* ---------------------------------------------------------------- Line */

export const LineChart = ({
  data,
  x,
  series,
  height = 260,
  fmt = (v) => v.toLocaleString(),
  xFmt = (v) => v,
  area,
  showTotal,
  xTilt,
  yMax,
}: {
  data: Row[];
  x: string;
  series: Series[];
  height?: number;
  fmt?: (v: number) => string;
  xFmt?: (v: string) => string;
  area?: boolean;
  showTotal?: boolean;
  /** Slants the x labels so many dates fit without running into each other. */
  xTilt?: boolean;
  /** The highest the scale may go (100 for a percentage). */
  yMax?: number;
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = {t: 12, r: 12, b: xTilt ? 46 : 26, l: 48};
  const iw = w - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const peak = Math.max(0, ...data.flatMap((d) => series.map((s) => val(d[s.key]) ?? 0)));
  const {max, ticks} = yMax !== undefined && peak * 1.02 >= yMax * 0.6 ? niceScale(yMax) : niceScale(peak * 1.02);
  const X = (i: number) => pad.l + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
  const Y = (v: number) => pad.t + ih - (v / max) * ih;
  const every = Math.ceil(data.length / Math.max(2, Math.floor(iw / (xTilt ? 30 : 70))));
  const gid = useMemo(() => `g${Math.random().toString(36).slice(2, 8)}`, []);

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (data.length - 1));
    setHover(Math.max(0, Math.min(data.length - 1, i)));
  };

  return (
    <div ref={ref} className="relative">
      <svg width={w} height={height} role="img" aria-label={`Line chart of ${series.map((s) => s.label).join(', ')}`}>
        {area &&
          series.map((s) => (
            <defs key={s.key}>
              <linearGradient id={`${gid}-${s.key}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={s.color} stopOpacity={0.22} />
                <stop offset="1" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            </defs>
          ))}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={w - pad.r} y1={Y(t)} y2={Y(t)} stroke={t === 0 ? 'var(--axis)' : 'var(--grid)'} />
            <text x={pad.l - 8} y={Y(t)} dy="0.32em" textAnchor="end" className="fill-fg-subtle text-[11px] tnum">
              {fmt(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) =>
          showX(i, data.length, every) ? (
            xTilt ? (
              <text key={i} x={X(i)} y={pad.t + ih + 14} transform={`rotate(-40 ${X(i)} ${pad.t + ih + 14})`} textAnchor="end" className="fill-fg-subtle text-[11px]">
                {xFmt(String(d[x]))}
              </text>
            ) : (
              <text key={i} x={X(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} className="fill-fg-subtle text-[11px]">
                {xFmt(String(d[x]))}
              </text>
            )
          ) : null,
        )}
        {series.map((s) => {
          // Runs of points with a value; a missing point ends a run.
          const runs: number[][] = [];
          data.forEach((d, i) => {
            if (val(d[s.key]) === null) return;
            const last = runs[runs.length - 1];
            if (last && last[last.length - 1] === i - 1) last.push(i);
            else runs.push([i]);
          });
          return (
            <g key={s.key}>
              {runs.map((run) => {
                const pts = run.map((i) => `${X(i)},${Y(val(data[i][s.key])!)}`);
                return run.length === 1 ? (
                  <circle key={run[0]} cx={X(run[0])} cy={Y(val(data[run[0]][s.key])!)} r={2} fill={s.color} />
                ) : (
                  <g key={run[0]}>
                    {area && <path d={`M${pts.join('L')}L${X(run[run.length - 1])},${Y(0)}L${X(run[0])},${Y(0)}Z`} fill={`url(#${gid}-${s.key})`} />}
                    <path d={`M${pts.join('L')}`} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  </g>
                );
              })}
            </g>
          );
        })}
        {hover !== null && (
          <g>
            <line x1={X(hover)} x2={X(hover)} y1={pad.t} y2={pad.t + ih} stroke="var(--axis)" strokeDasharray="3 3" />
            {series.map((s) =>
              val(data[hover][s.key]) === null ? null : <circle key={s.key} cx={X(hover)} cy={Y(val(data[hover][s.key])!)} r={4.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />,
            )}
          </g>
        )}
        <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </svg>
      {hover !== null && (
        <Tooltip x={X(hover)} y={pad.t} w={w}>
          <div className="mb-1 font-medium text-fg">{xFmt(String(data[hover][x]))}</div>
          {series.map((s) => (
            <TipRow key={s.key} color={s.color} label={s.label} value={val(data[hover][s.key]) === null ? '—' : fmt(val(data[hover][s.key])!)} />
          ))}
          {showTotal && <TipRow label="Total" value={fmt(series.reduce((n, s) => n + (val(data[hover][s.key]) ?? 0), 0))} strong />}
        </Tooltip>
      )}
    </div>
  );
};

/* ----------------------------------------------------------------- Bars */

export const BarChart = ({
  data,
  x,
  series,
  height = 260,
  fmt = (v) => v.toLocaleString(),
  xFmt = (v) => v,
  stacked = true,
  negativeKey,
}: {
  data: Row[];
  x: string;
  series: Series[];
  height?: number;
  fmt?: (v: number) => string;
  xFmt?: (v: string) => string;
  stacked?: boolean;
  /** A series drawn below the baseline (e.g. churn), same scale. */
  negativeKey?: Series;
}) => {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = {t: 12, r: 8, b: 26, l: 48};
  const iw = w - pad.l - pad.r;
  const ih = height - pad.t - pad.b;
  const totals = data.map((d) => (stacked ? series.reduce((n, s) => n + Number(d[s.key]), 0) : Math.max(...series.map((s) => Number(d[s.key])))));
  const negMax = negativeKey ? Math.max(...data.map((d) => Number(d[negativeKey.key]))) : 0;
  const {max, ticks} = niceScale(Math.max(...totals) * 1.02, 3);
  const negRange = negativeKey ? niceScale(negMax * 1.05, 1).max : 0;
  const span = max + negRange;
  const Y0 = pad.t + (max / span) * ih;
  const H = (v: number) => (v / span) * ih;
  const band = iw / data.length;
  const bw = Math.max(4, Math.min(36, band * 0.62));
  const every = Math.ceil(data.length / Math.max(2, Math.floor(iw / 56)));

  return (
    <div ref={ref} className="relative">
      <svg width={w} height={height} role="img" aria-label={`Bar chart of ${series.map((s) => s.label).join(', ')}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={w - pad.r} y1={Y0 - H(t)} y2={Y0 - H(t)} stroke="var(--grid)" />
            <text x={pad.l - 8} y={Y0 - H(t)} dy="0.32em" textAnchor="end" className="fill-fg-subtle text-[11px] tnum">
              {fmt(t)}
            </text>
          </g>
        ))}
        {negativeKey && (
          <text x={pad.l - 8} y={Y0 + H(negRange)} dy="-0.2em" textAnchor="end" className="fill-fg-subtle text-[11px] tnum">
            −{fmt(negRange)}
          </text>
        )}
        {data.map((d, i) => {
          const cx0 = pad.l + band * i + band / 2;
          let acc = 0;
          const segs = stacked
            ? series.map((s, k) => {
                const v = Number(d[s.key]);
                const h = Math.max(0, H(v) - (k > 0 && v > 0 ? 2 : 0));
                const y = Y0 - H(acc) - H(v);
                acc += v;
                const top = k === series.length - 1 || series.slice(k + 1).every((n) => Number(d[n.key]) === 0);
                return v > 0 ? <path key={s.key} d={barPath(cx0 - bw / 2, y, bw, h, top ? 4 : 0)} fill={s.color} /> : null;
              })
            : series.map((s, k) => {
                const sub = bw / series.length;
                const v = Number(d[s.key]);
                return <path key={s.key} d={barPath(cx0 - bw / 2 + k * sub + 1, Y0 - H(v), sub - 2, H(v), 3)} fill={s.color} />;
              });
          return (
            <g key={i} opacity={hover === null || hover === i ? 1 : 0.55}>
              {segs}
              {negativeKey && Number(d[negativeKey.key]) > 0 && <path d={barPathDown(cx0 - bw / 2, Y0 + 2, bw, H(Number(d[negativeKey.key])) - 2, 4)} fill={negativeKey.color} />}
              {showX(i, data.length, every) && (
                <text x={i === data.length - 1 ? pad.l + band * (i + 1) : cx0} y={height - 6} textAnchor={i === data.length - 1 ? 'end' : 'middle'} className="fill-fg-subtle text-[11px]">
                  {xFmt(String(d[x]))}
                </text>
              )}
              <rect x={pad.l + band * i} y={pad.t} width={band} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
            </g>
          );
        })}
        <line x1={pad.l} x2={w - pad.r} y1={Y0} y2={Y0} stroke="var(--axis)" />
      </svg>
      {hover !== null && (
        <Tooltip x={pad.l + band * hover + band / 2} y={pad.t} w={w}>
          <div className="mb-1 font-medium text-fg">{xFmt(String(data[hover][x]))}</div>
          {[...series].reverse().map((s) => (
            <TipRow key={s.key} color={s.color} label={s.label} value={fmt(Number(data[hover][s.key]))} />
          ))}
          {negativeKey && <TipRow color={negativeKey.color} label={negativeKey.label} value={`−${fmt(Number(data[hover][negativeKey.key]))}`} />}
          {stacked && series.length > 1 && <TipRow label="Total" value={fmt(totals[hover])} strong />}
        </Tooltip>
      )}
    </div>
  );
};

const barPath = (x: number, y: number, w: number, h: number, r: number) => {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};
const barPathDown = (x: number, y: number, w: number, h: number, r: number) => {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
};

/* -------------------------------------------------- Horizontal bar list */

export const BarList = ({
  items,
  fmt = (v) => v.toLocaleString(),
  color = 'var(--s1)',
}: {
  items: {label: ReactNode; value: number; sub?: string; color?: string}[];
  fmt?: (v: number) => string;
  color?: string;
}) => {
  const max = Math.max(...items.map((i) => i.value), 1);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <ul className="space-y-2.5">
      {items.map((it, i) => (
        <li key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} className="group">
          <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="truncate text-fg-body">{it.label}</span>
            <span className="text-fg tnum">
              {fmt(it.value)}
              {it.sub && <span className="ml-1.5 text-fg-subtle">{it.sub}</span>}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="h-full rounded-full transition-opacity" style={{width: `${(it.value / max) * 100}%`, background: it.color ?? color, opacity: hover === null || hover === i ? 1 : 0.5}} />
          </div>
        </li>
      ))}
    </ul>
  );
};

/* ------------------------------------------------ 100% segmented bar */

export const SegmentBar = ({items, fmt = (v) => v.toLocaleString()}: {items: {label: string; value: number; color: string}[]; fmt?: (v: number) => string}) => {
  const total = items.reduce((n, i) => n + i.value, 0) || 1;
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div>
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-full">
        {items.map((it, i) =>
          it.value > 0 ? (
            <div
              key={it.label}
              title={`${it.label}: ${fmt(it.value)}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className="h-full transition-opacity first:rounded-l-full last:rounded-r-full"
              style={{width: `${(it.value / total) * 100}%`, background: it.color, opacity: hover === null || hover === i ? 1 : 0.45}}
            />
          ) : null,
        )}
      </div>
      <ul className="mt-4 space-y-2">
        {items.map((it, i) => (
          <li
            key={it.label}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            className={cx('flex items-center justify-between rounded-md px-1 text-[13px]', hover === i && 'bg-surface-2')}
          >
            <span className="flex items-center gap-2 text-fg-body">
              <span className="size-2.5 rounded-[3px]" style={{background: it.color}} />
              {it.label}
            </span>
            <span className="text-fg tnum">
              {fmt(it.value)} <span className="ml-1 text-fg-subtle">{Math.round((it.value / total) * 100)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

/* ------------------------------------------------------------ Sparkline */

export const Sparkline = ({values, color = 'var(--brand-500)', width = 96, height = 30}: {values: number[]; color?: string; width?: number; height?: number}) => {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const X = (i: number) => (i / (values.length - 1)) * (width - 4) + 2;
  const Y = (v: number) => height - 3 - ((v - min) / (max - min || 1)) * (height - 6);
  const d = values.map((v, i) => `${X(i)},${Y(v)}`).join('L');
  return (
    <svg width={width} height={height} aria-hidden>
      <path d={`M${d}`} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={X(values.length - 1)} cy={Y(values[values.length - 1])} r={2.5} fill={color} />
    </svg>
  );
};

/* ------------------------------------------------------------- Heatmap */

/** Hour × weekday grid, one-hue sequential ramp (brand), hover per cell. */
export const Heatmap = ({grid, rows, fmt = (v) => String(v)}: {grid: number[][]; rows: string[]; fmt?: (v: number) => string}) => {
  const max = Math.max(...grid.flat());
  const [tip, setTip] = useState<{r: number; c: number} | null>(null);
  return (
    <div className="relative">
      <div className="grid gap-[3px]" style={{gridTemplateColumns: `36px repeat(${grid[0].length}, minmax(0, 1fr))`}}>
        {grid.map((row, r) => (
          <div key={r} className="contents">
            <span className="self-center text-[11px] text-fg-subtle">{rows[r]}</span>
            {row.map((v, c) => (
              <div
                key={c}
                onMouseEnter={() => setTip({r, c})}
                onMouseLeave={() => setTip(null)}
                className="aspect-square rounded-[3px] ring-fg/40 hover:ring-1"
                style={{background: `color-mix(in oklch, var(--brand-500) ${Math.round(8 + (v / max) * 88)}%, var(--surface-3))`}}
              />
            ))}
          </div>
        ))}
        <span />
        {grid[0].map((_, c) => (
          <span key={c} className="text-center text-[10px] text-fg-subtle">
            {c % 3 === 0 ? `${c}h` : ''}
          </span>
        ))}
      </div>
      {tip && (
        <div className="pointer-events-none absolute top-0 right-0 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-2xl">
          <span className="text-fg-muted">
            {rows[tip.r]} {tip.c}:00–{tip.c + 1}:00
          </span>
          <span className="ml-2 font-semibold text-fg tnum">{fmt(grid[tip.r][tip.c])}</span>
        </div>
      )}
    </div>
  );
};
