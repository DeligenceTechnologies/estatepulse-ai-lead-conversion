import {NOW} from '@/data/seed';

export const money = (n: number, digits = 0) =>
  n.toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: digits, minimumFractionDigits: digits});

export const num = (n: number) => n.toLocaleString('en-US');

export const compact = (n: number) =>
  Intl.NumberFormat('en-US', {notation: 'compact', maximumFractionDigits: n >= 1_000_000 ? 1 : n >= 10_000 ? 0 : 1}).format(n);

export const pct = (n: number, digits = 1) => `${n.toFixed(digits)}%`;

export const date = (iso: string) => new Date(iso).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'});
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', {month: 'short', day: 'numeric'});
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});

/** "3m ago", "5h ago", "2d ago", measured from the seed's fixed NOW. */
export const ago = (iso: string) => {
  if (!iso) return '—';
  const s = Math.max(0, (NOW.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return date(iso);
};

export const inDays = (iso: string) => Math.ceil((new Date(iso).getTime() - NOW.getTime()) / 86_400_000);

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase();

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

export const downloadCsv = (filename: string, rows: Record<string, unknown>[]) => {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const t = Array.isArray(v) ? v.join('; ') : String(v ?? '');
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const csv = [keys.join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv'}));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
};
