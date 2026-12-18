import React from 'react';
import {
  Bot,
  CalendarCheck,
  Check,
  ClipboardCheck,
  Clock,
  Copy,
  CreditCard,
  Gauge,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  Minus,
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

/**
 * A module's base permission, which its others need: its first, View (or Use for Ask RealtyVA), as on
 * the server (basePermissionOf). You cannot edit leads you cannot see: granting any other permission of
 * a module grants its base too, and revoking the base revokes the module.
 */
export const readKeyOf = (group: PermissionGroup): string | undefined => group.permissions[0]?.key;

/** `permissions` with one permission turned on or off, keeping each module's base rule. */
export function togglePermission(permissions: string[], group: PermissionGroup, key: string): string[] {
  const readKey = readKeyOf(group);
  const moduleKeys = group.permissions.map((p) => p.key);
  if (permissions.includes(key)) {
    return key === readKey ? permissions.filter((p) => !moduleKeys.includes(p)) : permissions.filter((p) => p !== key);
  }
  const add = readKey && key !== readKey && !permissions.includes(readKey) ? [key, readKey] : [key];
  return [...permissions, ...add];
}

/** `permissions` with a whole module turned on, or off when it was all on. */
export function toggleGroup(permissions: string[], group: PermissionGroup): string[] {
  const moduleKeys = group.permissions.map((p) => p.key);
  const all = moduleKeys.every((k) => permissions.includes(k));
  return all ? permissions.filter((p) => !moduleKeys.includes(p)) : [...new Set([...permissions, ...moduleKeys])];
}

/** Each module with its page's sidebar icon, so the table reads like the sidebar. */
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

/* ───────────────────────────── Permission matrix ───────────────────────────── */

type MatrixColumn = 'view' | 'all' | 'create' | 'edit' | 'delete';
const COLUMNS: { id: MatrixColumn; label: string }[] = [
  // View shows a person their own leads (or their own usage); Whole office, everyone's.
  { id: 'view', label: 'View' },
  { id: 'all', label: 'Whole office' },
  { id: 'create', label: 'Create' },
  { id: 'edit', label: 'Edit' },
  { id: 'delete', label: 'Delete' },
];

/** Which column a permission sits in; any other action (assign, outreach, merge…) goes under More. */
const columnOf = (key: string): MatrixColumn | null => {
  const action = key.split('.').pop();
  if (action === 'view' || key === 'assistant.use') return 'view';
  if (action === 'view_all') return 'all';
  if (action === 'create' || action === 'upload') return 'create';
  if (action === 'edit' || action === 'manage') return 'edit';
  if (action === 'delete') return 'delete';
  return null;
};

/** A short name for a permission under More: the action in its key, e.g. lead.assign → Assign. */
const extraName = (key: string): string => {
  const action = key.split('.').pop() ?? key;
  const names: Record<string, string> = {
    crm_write: 'CRM edits',
    bulk: 'Bulk actions',
    takeover: 'Take over',
    receive: 'Gets leads',
    phone_numbers: 'Phone numbers',
  };
  return names[action] ?? action.charAt(0).toUpperCase() + action.slice(1);
};

const Tick: React.FC<{ on: boolean; label: string; disabled: boolean; onClick: () => void }> = ({ on, label, disabled, onClick }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={on}
    aria-label={label}
    title={label}
    onClick={onClick}
    disabled={disabled}
    className={`w-6 h-6 rounded-md border flex items-center justify-center transition-colors mx-auto ${
      on ? 'bg-emerald-600 border-emerald-500 text-on-accent' : 'border-slate-700 bg-slate-950/60'
    } ${disabled ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer hover:border-emerald-500'}`}
  >
    {on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
  </button>
);

/**
 * Areas down the side, View / Create / Edit / Delete across, and the actions that fit no column
 * (assign, import, bulk…) as chips under More. Each tick keeps the module's base rule (togglePermission).
 */
export const PermissionMatrix: React.FC<{
  groups: PermissionGroup[];
  granted: string[];
  disabled: boolean;
  onToggle: (group: PermissionGroup, key: string) => void;
  onToggleAll: (group: PermissionGroup) => void;
}> = ({ groups, granted, disabled, onToggle, onToggleAll }) => (
  <div className="overflow-x-auto custom-scrollbar">
    <table className="w-full min-w-[40rem] text-xs">
      <thead>
        <tr className="text-left text-2xs uppercase tracking-wider text-slate-500">
          <th className="px-3 py-2 font-semibold">Area</th>
          {COLUMNS.map((c) => (
            <th key={c.id} className="w-16 px-1 py-2 font-semibold text-center">
              {c.label}
            </th>
          ))}
          <th className="px-3 py-2 font-semibold">More</th>
          <th className="w-12 px-3 py-2 font-semibold text-center">All</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-800/70">
        {groups.map((group, index) => {
          const Icon = MODULE_ICON[group.module] ?? KeyRound;
          const count = group.permissions.filter((p) => granted.includes(p.key)).length;
          const all = count === group.permissions.length;
          const some = count > 0 && !all;
          const extras = group.permissions.filter((p) => columnOf(p.key) === null);
          // A heading row where the sidebar starts a new section, so the table follows the sidebar.
          const section = group.section && group.section !== groups[index - 1]?.section ? group.section : null;
          return (
            <React.Fragment key={group.module}>
              {section && (
                <tr className="bg-slate-950/50">
                  <th colSpan={COLUMNS.length + 3} scope="colgroup" className="px-3 pt-3 pb-1.5 text-left text-2xs font-bold uppercase tracking-wider text-slate-500">
                    {section}
                  </th>
                </tr>
              )}
              <tr className="hover:bg-slate-800/20 transition-colors">
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${count ? 'bg-emerald-500/10 text-emerald-300' : 'bg-slate-800/80 text-slate-500'}`}>
                      <Icon className="w-3.5 h-3.5" aria-hidden />
                    </span>
                    <p className="font-semibold text-slate-100 truncate">{group.label}</p>
                  </div>
                </td>
                {COLUMNS.map((c) => {
                  const p = group.permissions.find((x) => columnOf(x.key) === c.id);
                  return (
                    <td key={c.id} className="px-1 py-2.5 text-center">
                      {p ? (
                        <Tick on={granted.includes(p.key)} label={p.label} disabled={disabled} onClick={() => onToggle(group, p.key)} />
                      ) : (
                        <span className="text-slate-700" aria-hidden>
                          —
                        </span>
                      )}
                    </td>
                  );
                })}
                <td className="px-3 py-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {extras.map((p) => {
                      const on = granted.includes(p.key);
                      return (
                        <button
                          key={p.key}
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          aria-label={p.label}
                          title={p.label}
                          onClick={() => onToggle(group, p.key)}
                          disabled={disabled}
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium transition-colors ${
                            on ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-slate-700 text-slate-400'
                          } ${disabled ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer hover:border-emerald-500/60'}`}
                        >
                          {on && <Check className="w-3 h-3" strokeWidth={3} aria-hidden />}
                          {extraName(p.key)}
                        </button>
                      );
                    })}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-center">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={some ? 'mixed' : all}
                    aria-label={`All ${group.label} permissions`}
                    title={all ? 'Turn all off' : 'Turn all on'}
                    onClick={() => onToggleAll(group)}
                    disabled={disabled}
                    className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center mx-auto transition-colors ${
                      all || some ? 'bg-emerald-600/80 border-emerald-500 text-on-accent' : 'border-slate-600 bg-slate-900'
                    } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-emerald-500'}`}
                  >
                    {all ? <Check className="w-3 h-3" strokeWidth={3} /> : some ? <Minus className="w-3 h-3" strokeWidth={3} /> : null}
                  </button>
                </td>
              </tr>
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  </div>
);
