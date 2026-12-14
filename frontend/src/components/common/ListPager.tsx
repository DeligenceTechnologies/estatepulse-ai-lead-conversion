import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from './Button';
import type { PaginationMeta } from './Pagination';

/** "51–100 of 342": the rows on this page out of every match. */
export function pageRange(meta: Pick<PaginationMeta, 'page' | 'limit' | 'count' | 'total'>): string {
  if (meta.count === 0) return `0 of ${meta.total.toLocaleString()}`;
  const first = (meta.page - 1) * meta.limit + 1;
  const last = first + meta.count - 1;
  return `${first.toLocaleString()}–${last.toLocaleString()} of ${meta.total.toLocaleString()}`;
}

/**
 * Previous / next under a list too narrow for the full Pagination bar (a list beside its detail
 * panel). Shows nothing while everything fits on one page.
 */
export const ListPager: React.FC<{
  meta: PaginationMeta;
  onPageChange: (page: number) => void;
  /** Blocks paging while a page is loading. */
  disabled?: boolean;
  /** Newest-first lists read better as "Newer" / "Older". */
  labels?: { previous: string; next: string };
}> = ({ meta, onPageChange, disabled = false, labels = { previous: 'Previous page', next: 'Next page' } }) => {
  if (meta.totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800 text-2xs text-slate-400">
      <span aria-live="polite" className="tabular-nums">
        {pageRange(meta)}
      </span>
      <div className="flex items-center gap-1">
        <IconButton
          variant="outline"
          size="sm"
          icon={<ChevronLeft />}
          aria-label={labels.previous}
          onClick={() => onPageChange(meta.page - 1)}
          disabled={disabled || !meta.hasPrevPage}
        />
        <span className="px-1 tabular-nums">{`${meta.page} / ${meta.totalPages}`}</span>
        <IconButton
          variant="outline"
          size="sm"
          icon={<ChevronRight />}
          aria-label={labels.next}
          onClick={() => onPageChange(meta.page + 1)}
          disabled={disabled || !meta.hasNextPage}
        />
      </div>
    </div>
  );
};
