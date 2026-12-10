import {ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Inbox} from 'lucide-react';
import {useEffect, useMemo, useState, type ReactNode} from 'react';
import {cx} from '@/lib/format';
import {Empty} from '.';

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Present = the column sorts on this value. */
  sort?: (row: T) => string | number;
  align?: 'left' | 'right';
  className?: string;
  hideBelow?: 'md' | 'lg' | 'xl';
}

const HIDE = {md: 'hidden md:table-cell', lg: 'hidden lg:table-cell', xl: 'hidden xl:table-cell'};

export function DataTable<T extends {id: string}>({
  rows,
  columns,
  onRowClick,
  selectable,
  bulkActions,
  pageSize = 12,
  initialSort,
  emptyTitle = 'Nothing matches',
  emptyBody = 'Try a different search or clear the filters.',
}: {
  rows: T[];
  columns: Column<T>[];
  onRowClick?: (row: T) => void;
  selectable?: boolean;
  bulkActions?: (ids: string[], clear: () => void) => ReactNode;
  pageSize?: number;
  initialSort?: {key: string; dir: 'asc' | 'desc'};
  emptyTitle?: string;
  emptyBody?: string;
}) {
  const [sort, setSort] = useState(initialSort);
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort?.key);
    if (!col?.sort || !sort) return rows;
    const f = col.sort;
    return [...rows].sort((a, b) => {
      const x = f(a);
      const y = f(b);
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return sort.dir === 'asc' ? r : -r;
    });
  }, [rows, columns, sort]);

  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  useEffect(() => setPage(0), [rows.length]);
  const view = sorted.slice(page * pageSize, page * pageSize + pageSize);
  const allOnPage = view.length > 0 && view.every((r) => sel.has(r.id));

  const toggleSort = (key: string) =>
    setSort((s) => (s?.key !== key ? {key, dir: 'desc'} : s.dir === 'desc' ? {key, dir: 'asc'} : undefined));
  const toggleRow = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const togglePage = () =>
    setSel((s) => {
      const n = new Set(s);
      view.forEach((r) => (allOnPage ? n.delete(r.id) : n.add(r.id)));
      return n;
    });

  return (
    <div className="relative">
      {selectable && sel.size > 0 && bulkActions && (
        <div className="anim-pop flex items-center gap-3 border-b border-line bg-brand-soft px-4 py-2 text-sm">
          <span className="font-medium text-fg tnum">{sel.size} selected</span>
          <div className="flex flex-wrap gap-2">{bulkActions([...sel], () => setSel(new Set()))}</div>
          <button onClick={() => setSel(new Set())} className="ml-auto text-[13px] text-fg-muted hover:text-fg">
            Clear
          </button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line text-left">
              {selectable && (
                <th className="w-10 py-2.5 pl-4">
                  <input type="checkbox" aria-label="Select page" checked={allOnPage} onChange={togglePage} className="size-3.5 cursor-pointer accent-[var(--brand-600)]" />
                </th>
              )}
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cx('px-4 py-2.5 text-xs font-medium tracking-wide whitespace-nowrap text-fg-subtle uppercase', c.align === 'right' && 'text-right', c.hideBelow && HIDE[c.hideBelow])}
                >
                  {c.sort ? (
                    <button onClick={() => toggleSort(c.key)} className={cx('inline-flex items-center gap-1 uppercase hover:text-fg', sort?.key === c.key && 'text-fg')}>
                      {c.header}
                      {sort?.key === c.key ? sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : <ChevronsUpDown size={12} className="opacity-50" />}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.map((r) => (
              <tr
                key={r.id}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={cx('border-b border-line/70 last:border-0 transition-colors', onRowClick && 'cursor-pointer hover:bg-surface-2', sel.has(r.id) && 'bg-brand-soft/60')}
              >
                {selectable && (
                  <td className="py-3 pl-4" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label="Select row" checked={sel.has(r.id)} onChange={() => toggleRow(r.id)} className="size-3.5 cursor-pointer accent-[var(--brand-600)]" />
                  </td>
                )}
                {columns.map((c) => (
                  <td key={c.key} className={cx('px-4 py-3 align-middle', c.align === 'right' && 'text-right tnum', c.hideBelow && HIDE[c.hideBelow], c.className)}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {view.length === 0 && <Empty icon={<Inbox size={20} />} title={emptyTitle} body={emptyBody} />}
      {sorted.length > pageSize && (
        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-fg-subtle">
          <span className="tnum">
            {page * pageSize + 1}–{Math.min(sorted.length, (page + 1) * pageSize)} of {sorted.length}
          </span>
          <div className="flex items-center gap-1">
            <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page" className="rounded-md p-1.5 hover:bg-surface-3 disabled:opacity-40">
              <ChevronLeft size={16} />
            </button>
            <span className="px-1 tnum">
              {page + 1} / {pages}
            </span>
            <button disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} aria-label="Next page" className="rounded-md p-1.5 hover:bg-surface-3 disabled:opacity-40">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
