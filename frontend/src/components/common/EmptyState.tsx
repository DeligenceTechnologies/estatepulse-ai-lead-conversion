import React from 'react';

/** One thing the page will hold once it has data: a small icon, a name and a line about it. */
export interface EmptyStatePoint {
  icon: React.ReactNode;
  title: string;
  text: string;
}

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  /** One or two sentences: why it is empty and when it fills. */
  children?: React.ReactNode;
  /** What the page shows once there is data, so an empty page still says what it is for. */
  points?: EmptyStatePoint[];
  /** The next step, when there is one (a Button). */
  action?: React.ReactNode;
  /**
   * page: a card that stands in for the whole list, for a page with nothing in it at all.
   * inline: no card, for inside a list that a search or a filter emptied.
   */
  variant?: 'page' | 'inline';
  className?: string;
}

/**
 * What a list shows when it loaded fine and holds nothing.
 *
 * Not for a failed read (LoadError) or one still on its way (PageLoader): those would make a
 * broken or loading page look like an empty account.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, children, points, action, variant = 'page', className = '' }) => {
  const page = variant === 'page';
  return (
    <div
      className={`text-center ${
        page ? 'bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl px-6 py-12 sm:py-16' : 'px-4 py-10'
      } ${className}`}
    >
      <div
        className={`mx-auto flex items-center justify-center rounded-2xl border ${
          page
            ? 'w-14 h-14 bg-emerald-500/10 border-emerald-500/25 text-emerald-400 [&>svg]:w-6 [&>svg]:h-6'
            : 'w-11 h-11 bg-slate-950/60 border-slate-800 text-slate-400 [&>svg]:w-5 [&>svg]:h-5'
        }`}
      >
        {icon}
      </div>

      <h3 className={`font-bold text-white tracking-tight ${page ? 'mt-5 text-lg' : 'mt-4 text-sm'}`}>{title}</h3>
      {children && (
        <div className={`mx-auto mt-1.5 max-w-md leading-relaxed text-slate-400 ${page ? 'text-sm' : 'text-xs'}`}>{children}</div>
      )}

      {points && points.length > 0 && (
        <ul className={`mx-auto mt-8 grid max-w-3xl grid-cols-1 gap-3 text-left ${points.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          {points.map((p) => (
            <li key={p.title} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <span className="shrink-0 text-emerald-400 [&>svg]:w-4 [&>svg]:h-4">{p.icon}</span>
                {p.title}
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{p.text}</p>
            </li>
          ))}
        </ul>
      )}

      {action && <div className={`flex flex-wrap justify-center gap-2 ${page ? 'mt-8' : 'mt-4'}`}>{action}</div>}
    </div>
  );
};
