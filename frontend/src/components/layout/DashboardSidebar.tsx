import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { ExternalLink, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';
import { IconButton } from '../common/Button';

/** What a badge's number means: `brand` is work waiting for you, `warning` is something to clean up. */
export type BadgeTone = 'brand' | 'warning';

export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  /** One line on what the page is for, shown on hover. */
  hint?: string;
  badge?: number;
  /** Hover text for the badge, saying what it counts. */
  badgeTitle?: string;
  badgeTone?: BadgeTone;
  /** Navigable but not built yet. */
  soon?: boolean;
  /** A page outside the app (e.g. the product guide): opens in a new tab instead of switching views. */
  href?: string;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

interface DashboardSidebarProps {
  groups: NavGroup[];
  activeId: string | undefined;
  onSelect: (id: string) => void;
  /** Desktop only: icons-only rail. Phones always get the full drawer. */
  collapsed: boolean;
  mobileOpen: boolean;
  onToggle: () => void;
  onMobileClose: () => void;
  /** Shown under the links, e.g. the Connected apps list. */
  footer?: React.ReactNode;
}

const BADGE: Record<BadgeTone, string> = {
  brand: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-500/30',
  warning: 'bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/30',
};
const BADGE_DOT: Record<BadgeTone, string> = { brand: 'bg-emerald-400', warning: 'bg-amber-400' };

const NavRow: React.FC<{ item: NavItem; active: boolean; collapsed: boolean; onClick: () => void }> = ({
  item,
  active,
  collapsed,
  onClick,
}) => {
  const Icon = item.icon;
  const tone = item.badgeTone ?? 'brand';
  const tooltip = collapsed ? [item.label, item.hint].filter(Boolean).join(' — ') : item.hint;
  // An outside page is a real link, in a new tab, so the app stays where it was.
  const Tag = item.href ? 'a' : 'button';
  const linkProps = item.href ? { href: item.href, target: '_blank', rel: 'noopener noreferrer' } : { type: 'button' as const };
  return (
    <Tag
      {...linkProps}
      onClick={onClick}
      title={tooltip}
      aria-current={active ? 'page' : undefined}
      className={`group relative w-full flex items-center rounded-xl text-sm transition-all duration-200 cursor-pointer gap-2.5 px-2 py-1.5 ${
        collapsed ? 'lg:justify-center lg:gap-0 lg:px-0 lg:h-11' : ''
      } ${
        active
          ? 'bg-gradient-to-r from-emerald-500/15 via-emerald-500/5 to-transparent text-emerald-200 font-bold'
          : 'font-semibold text-slate-300 hover:text-slate-100 hover:bg-slate-800/60'
      }`}
    >
      {active && (
        <span
          aria-hidden
          className="absolute -left-2 top-1/2 -translate-y-1/2 h-7 w-1 rounded-r-full bg-emerald-400 shadow-[0_0_12px] shadow-emerald-400/70"
        />
      )}
      <span
        aria-hidden
        className={`shrink-0 grid place-items-center w-8 h-8 rounded-lg transition-colors duration-200 ${
          active
            ? 'bg-gradient-to-br from-emerald-500 to-emerald-600 text-on-accent shadow-md shadow-emerald-500/30'
            : 'bg-slate-800/70 text-slate-400 group-hover:bg-slate-800 group-hover:text-emerald-300'
        }`}
      >
        <Icon className="w-4 h-4" strokeWidth={active ? 2.4 : 2} />
      </span>
      <span className={`flex-1 text-left truncate ${collapsed ? 'lg:sr-only' : ''}`}>{item.label}</span>
      {item.href && <ExternalLink aria-hidden className={`w-3.5 h-3.5 shrink-0 text-slate-500 ${collapsed ? 'lg:hidden' : ''}`} />}
      {item.soon && (
        <span
          className={`text-2xs font-semibold px-1.5 rounded-md bg-slate-800 text-slate-400 ${collapsed ? 'lg:hidden' : ''}`}
        >
          Soon
        </span>
      )}
      {!!item.badge && (
        <>
          <span
            title={item.badgeTitle}
            className={`text-2xs font-bold px-1.5 min-w-5 text-center rounded-full tabular-nums ${BADGE[tone]} ${
              collapsed ? 'lg:hidden' : ''
            }`}
          >
            {item.badge > 99 ? '99+' : item.badge}
          </span>
          {collapsed && (
            <span
              aria-hidden
              className={`hidden lg:block absolute top-1.5 right-2.5 w-2 h-2 rounded-full ring-2 ring-slate-900 ${BADGE_DOT[tone]}`}
            />
          )}
        </>
      )}
    </Tag>
  );
};

/**
 * The left navigation shared by the owner and agent apps: brand, grouped
 * links with a bar marking the open page, and a collapse toggle that turns it
 * into an icon rail on desktop. Below `lg` it is a drawer the navbar opens.
 */
export const DashboardSidebar: React.FC<DashboardSidebarProps> = ({
  groups,
  activeId,
  onSelect,
  collapsed,
  mobileOpen,
  onToggle,
  onMobileClose,
  footer,
}) => {
  return (
    <aside
      className={`fixed lg:static inset-y-0 left-0 z-50 h-screen flex flex-col shrink-0 overflow-hidden select-none
        bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950 border-r border-slate-800 shadow-(--shadow-drawer) lg:shadow-none
        transition-[width,transform] duration-300 ease-in-out w-64 ${collapsed ? 'lg:w-[72px]' : ''}
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0`}
    >
      {/* A soft brand glow behind the logo. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-24 -left-16 w-64 h-64 rounded-full bg-emerald-500/10 blur-3xl"
      />

      {/* Brand */}
      <div
        className={`relative h-16 shrink-0 flex items-center justify-between px-4 ${
          collapsed ? 'lg:justify-center lg:px-2' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => onSelect('dashboard')}
          title="RealtyVA home"
          className="flex items-center min-w-0 cursor-pointer"
        >
          {/* The full name when there is room; the mark alone in the 72px collapsed rail. */}
          <BrandLogo variant="compact" className={`h-9 w-auto max-w-full object-contain object-left ${collapsed ? 'lg:hidden' : ''}`} />
          <BrandLogo variant="mark" className={`hidden w-11 h-11 ${collapsed ? 'lg:block' : ''}`} />
        </button>
        <IconButton className="lg:hidden" onClick={onMobileClose} aria-label="Close menu" icon={<X />} />
      </div>

      {/* Links */}
      <nav aria-label="Main" className="relative flex-1 min-h-0 overflow-y-auto custom-scrollbar px-2 pb-3 border-t border-slate-800/70 pt-3">
        {groups.map((group, gi) => (
          <div key={group.label ?? gi} className={gi === 0 ? '' : 'mt-4'}>
            {group.label && (
              <>
                <div className={`flex items-center gap-2 px-2.5 mb-1.5 ${collapsed ? 'lg:sr-only' : ''}`}>
                  <p className="text-2xs font-bold uppercase tracking-wider text-slate-500">{group.label}</p>
                  <span aria-hidden className="flex-1 h-px bg-slate-800/80" />
                </div>
                {collapsed && <div aria-hidden className="hidden lg:block mx-3 mb-2 border-t border-slate-800" />}
              </>
            )}
            <ul className="flex flex-col gap-0.5 list-none">
              {group.items.map((item) => (
                <li key={item.id}>
                  <NavRow
                    item={item}
                    active={activeId === item.id}
                    collapsed={collapsed}
                    onClick={() => {
                      if (!item.href) onSelect(item.id);
                      onMobileClose();
                    }}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
        {footer}
      </nav>

      {/* Collapse (desktop only) */}
      <div className="relative hidden lg:block shrink-0 border-t border-slate-800 p-2">
        <button
          type="button"
          onClick={onToggle}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          className={`w-full flex items-center gap-2.5 rounded-xl text-sm font-semibold text-slate-400
            hover:text-emerald-300 hover:bg-slate-800/60 transition-colors cursor-pointer ${
              collapsed ? 'justify-center h-10' : 'px-3 py-2'
            }`}
        >
          {collapsed ? (
            <PanelLeftOpen className="w-[18px] h-[18px]" aria-hidden />
          ) : (
            <>
              <PanelLeftClose className="w-[17px] h-[17px]" aria-hidden />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
};
