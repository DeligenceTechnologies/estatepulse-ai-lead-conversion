import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Bot,
  CalendarCheck,
  Check,
  ChevronDown,
  ClipboardCheck,
  Clock,
  Copy,
  CreditCard,
  Gauge,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  PhoneCall,
  Plug,
  Repeat,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import type { PermissionGroup } from '../../utils/usersApi';

/** Shared by the Roles & Permissions page and the New role dialog. */

/* ───────────────────────────── What a role can do on a page ───────────────────────────── */

/**
 * The only words the Roles screen uses: on each page a role can View, Create, Edit and Delete, or
 * have All of them. Every permission of a page falls under one of the four (upload is Create, approve
 * or merge is Edit, disconnect is Delete...), so nothing else is ever shown.
 */
export type Action = 'view' | 'create' | 'edit' | 'delete';
export const ACTIONS: readonly Action[] = ['view', 'create', 'edit', 'delete'];

export const ACTION_LABEL: Record<Action, string> = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete' };

const ACTION_OF: Record<string, Action> = {
  view: 'view',
  view_all: 'view',
  create: 'create',
  upload: 'create',
  delete: 'delete',
  disconnect: 'delete',
};

/** Which of the four a permission is: anything that changes things and is not Create or Delete is Edit. */
export const actionOf = (key: string): Action => ACTION_OF[key.split('.').pop() ?? ''] ?? 'edit';

/** A page's permissions under each of the four; an action the page has none of is not offered. */
export const actionKeys = (group: PermissionGroup): Partial<Record<Action, string[]>> => {
  const out: Partial<Record<Action, string[]>> = {};
  for (const p of group.permissions) (out[actionOf(p.key)] ??= []).push(p.key);
  return out;
};

/** The actions a page offers, in View, Create, Edit, Delete order. */
export const actionsOf = (group: PermissionGroup): Action[] => {
  const keys = actionKeys(group);
  return ACTIONS.filter((a) => keys[a]?.length);
};

/** The actions `permissions` give on a page: one counts when all its permissions are held. */
export function actionsHeld(permissions: string[], group: PermissionGroup): Action[] {
  const keys = actionKeys(group);
  return actionsOf(group).filter((a) => keys[a]!.every((k) => permissions.includes(k)));
}

/** Whether `permissions` give everything on a page. */
export const hasAll = (permissions: string[], group: PermissionGroup): boolean =>
  group.permissions.length > 0 && group.permissions.every((p) => permissions.includes(p.key));

/**
 * `permissions` with one action of a page turned on or off. Nothing can be done on a page one cannot
 * open, so turning on Create, Edit or Delete turns on View too, and turning View off turns the page off.
 */
export function toggleAction(permissions: string[], group: PermissionGroup, action: Action): string[] {
  const keys = actionKeys(group);
  const own = keys[action] ?? [];
  const page = group.permissions.map((p) => p.key);
  const on = own.every((k) => permissions.includes(k));
  if (on) return action === 'view' ? permissions.filter((k) => !page.includes(k)) : permissions.filter((k) => !own.includes(k));
  return [...new Set([...permissions, ...own, ...(keys.view ?? [])])];
}

/** `permissions` with a whole page on (All) or off. */
export function setAll(permissions: string[], group: PermissionGroup, on: boolean): string[] {
  const page = group.permissions.map((p) => p.key);
  const rest = permissions.filter((k) => !page.includes(k));
  return on ? [...rest, ...page] : rest;
}

/**
 * The pages a role opens. The pages every member has (Dashboard, Leads, Call History...) carry no
 * permissions a role can give, so they are not on the list: everyone has them with their own data,
 * and only the Owner sees the whole office there.
 */
export const rolePages = (groups: PermissionGroup[]): PermissionGroup[] => groups.filter((g) => g.permissions.length > 0);

/** What the dropdown's button says: No access, All, or the actions held ("View, Edit"). */
export function accessSummary(permissions: string[], group: PermissionGroup): string {
  if (hasAll(permissions, group)) return 'All';
  const held = actionsHeld(permissions, group);
  return held.length ? held.map((a) => ACTION_LABEL[a]).join(', ') : 'No access';
}

/* ───────────────────────────── Look ───────────────────────────── */

/** Each module with its page's sidebar icon, so the list reads like the sidebar. */
const MODULE_ICON: Record<string, React.ElementType> = {
  assistant: Sparkles,
  dashboard: LayoutDashboard,
  ai_usage: Gauge,
  call_assistant: Bot,
  integration: Plug,
  lead: Users,
  followup: Repeat,
  import: ClipboardCheck,
  duplicate: Copy,
  call: PhoneCall,
  conversation: MessageSquare,
  appointment: CalendarCheck,
  availability: Clock,
  billing: CreditCard,
  organization: Settings,
  user: UserCheck,
  role: ShieldCheck,
};

export const fieldClass =
  'w-full h-9 bg-slate-950 border border-slate-800 rounded-lg px-3 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-500/15 disabled:opacity-60 transition-colors';

const CheckBox: React.FC<{ on: boolean }> = ({ on }) => (
  <span
    aria-hidden
    className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
      on ? 'bg-emerald-600 border-emerald-500 text-on-accent' : 'border-slate-600 bg-slate-900'
    }`}
  >
    {on && <Check className="w-3 h-3" strokeWidth={3} />}
  </span>
);

/* ───────────────────────────── Page list ───────────────────────────── */

/**
 * Each page a role opens, with a dropdown of All, View, Create, Edit and Delete. Pages follow the
 * sidebar's sections; the pages every member has are not here.
 *
 * `fixed` is access that comes from elsewhere and cannot be taken away here: a member's roles, when
 * the list gives that member permissions alone. It shows ticked, marked "From their role", and
 * `onChange` gets only what is given here.
 */
export const PermissionMatrix: React.FC<{
  groups: PermissionGroup[];
  granted: string[];
  fixed?: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}> = ({ groups, granted: own, fixed = [], disabled, onChange }) => {
  const shown = rolePages(groups);
  const granted = fixed.length ? [...new Set([...own, ...fixed])] : own;
  const change = (next: string[]): void => onChange(fixed.length ? next.filter((k) => !fixed.includes(k)) : next);
  return (
    <div className="divide-y divide-slate-800/70">
      {shown.map((group, index) => {
        const Icon = MODULE_ICON[group.module] ?? KeyRound;
        const all = hasAll(granted, group);
        const open = actionsHeld(granted, group).length > 0;
        const section = group.section && group.section !== shown[index - 1]?.section ? group.section : null;
        return (
          <React.Fragment key={group.module}>
            {section && <p className="px-3 pt-4 pb-1.5 text-2xs font-bold uppercase tracking-wider text-slate-500">{section}</p>}
            <div className="flex items-center gap-3 px-3 py-2.5 hover:bg-slate-800/20 transition-colors">
              <span
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  all ? 'bg-emerald-500/15 text-emerald-300' : open ? 'bg-sky-500/10 text-sky-300' : 'bg-slate-800/80 text-slate-500'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden />
              </span>
              <p className="flex-1 min-w-0 text-sm font-semibold text-slate-100 truncate">{group.label}</p>
              <AccessDropdown group={group} granted={granted} fixed={fixed} disabled={disabled} onChange={change} />
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};

/**
 * The dropdown: All on top, then View, Create, Edit and Delete with what each lets them do on this
 * page. It floats over the page (fixed), so the list's scrolling never cuts it off.
 */
const AccessDropdown: React.FC<{
  group: PermissionGroup;
  granted: string[];
  fixed: string[];
  disabled: boolean;
  onChange: (next: string[]) => void;
}> = ({ group, granted, fixed, disabled, onChange }) => {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const keys = actionKeys(group);
  const all = hasAll(granted, group);
  const held = actionsHeld(granted, group);
  const summary = accessSummary(granted, group);

  // Below the button, or above it when there is no room below.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const right = window.innerWidth - r.right;
    setPlace(window.innerHeight - r.bottom < 300 && r.top > 300 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
  }, [open]);

  // Closes on a click outside, Escape, scrolling or resizing.
  useEffect(() => {
    if (!open) return;
    const close = (): void => setOpen(false);
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        close();
        button.current?.focus();
      }
    };
    const onScroll = (e: Event): void => {
      if (!menu.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const tone = all
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
    : held.length
      ? 'border-sky-500/40 bg-sky-500/10 text-sky-200'
      : 'border-slate-700 bg-slate-950/60 text-slate-400';

  /** Whether `keys` all come from elsewhere (their role): ticked, and not taken away here. */
  const locked = (keys: string[]): boolean => fixed.length > 0 && keys.every((k) => fixed.includes(k));

  const option = (key: string, on: boolean, title: string, text: string, fromRole: boolean, onClick: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      aria-disabled={fromRole}
      onClick={fromRole ? undefined : onClick}
      className={`w-full flex items-start gap-2.5 px-3 py-2 text-left transition-colors ${fromRole ? 'opacity-70 cursor-default' : 'hover:bg-slate-800/70 cursor-pointer'}`}
    >
      <CheckBox on={on} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
          {title}
          {fromRole && <span className="rounded bg-slate-800 px-1.5 py-px text-2xs font-medium text-slate-400">From their role</span>}
        </span>
        <span className="block text-2xs text-slate-400 leading-snug">{text}</span>
      </span>
    </button>
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${group.label}: ${summary}`}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        className={`w-44 h-8 shrink-0 inline-flex items-center justify-between gap-2 rounded-lg border px-3 text-xs font-semibold transition-colors ${tone} ${
          disabled ? 'cursor-not-allowed opacity-80' : 'cursor-pointer hover:border-emerald-500/60'
        }`}
      >
        <span className="truncate">{summary}</span>
        {!disabled && <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />}
      </button>
      {open && place && (
        <div
          ref={menu}
          role="menu"
          aria-label={`${group.label} permissions`}
          style={{ position: 'fixed', top: place.top, bottom: place.bottom, right: place.right }}
          className="z-50 w-72 max-h-80 overflow-y-auto custom-scrollbar rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/40 py-1"
        >
          {option('all', all, 'All', `Everything on ${group.label}`, locked(group.permissions.map((p) => p.key)), () =>
            onChange(setAll(granted, group, !all)),
          )}
          <div className="my-1 border-t border-slate-800" />
          {actionsOf(group).map((a) =>
            option(
              a,
              held.includes(a),
              ACTION_LABEL[a],
              group.permissions
                .filter((p) => keys[a]!.includes(p.key))
                .map((p) => p.label)
                .join('; '),
              locked(keys[a]!),
              () => onChange(toggleAction(granted, group, a)),
            ),
          )}
        </div>
      )}
    </>
  );
};
