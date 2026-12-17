import React from 'react';
import { Bot, Building2, Check, Contact, CreditCard, KeyRound, Minus, Plug, Search, Shield, Sparkles, Users } from 'lucide-react';
import type { PermissionGroup } from '../../utils/usersApi';

/** Shared by the Roles & Permissions page and the Create role dialog. */

/**
 * A module's base permission, which its others need: `<module>.read`, or assistant.use for Ask RealtyVA.
 * You cannot edit users you cannot see: granting any other permission of a module grants its base too,
 * and revoking the base revokes the module.
 */
export const readKeyOf = (group: PermissionGroup): string | undefined =>
  group.permissions.find((p) => p.key.endsWith('.read') || p.key === 'assistant.use')?.key;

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

/** The groups after a search and an on / off filter; modules with nothing left are left out. */
export function filterGroups(groups: PermissionGroup[], granted: string[], query: string, show: 'all' | 'on' | 'off') {
  const q = query.trim().toLowerCase();
  return groups
    .map((group) => {
      const moduleHit = q !== '' && group.label.toLowerCase().includes(q);
      const permissions = group.permissions.filter((p) => {
        const on = granted.includes(p.key);
        if (show === 'on' && !on) return false;
        if (show === 'off' && on) return false;
        return !q || moduleHit || p.label.toLowerCase().includes(q) || p.key.toLowerCase().includes(q);
      });
      return { group, permissions };
    })
    .filter((g) => g.permissions.length > 0);
}

/** An icon per module, so the grid can be scanned at a glance. */
const MODULE_ICON: Record<string, React.ElementType> = {
  organization: Building2,
  user: Users,
  role: Shield,
  lead: Contact,
  integration: Plug,
  automation: Bot,
  assistant: Sparkles,
  billing: CreditCard,
};

export const PermissionGroupCard: React.FC<{
  group: PermissionGroup;
  /** The permissions left after a search or filter; all of them when left out. */
  visible?: PermissionGroup['permissions'];
  granted: string[];
  disabled: boolean;
  onToggle: (key: string) => void;
  onToggleAll: () => void;
}> = ({ group, visible = group.permissions, granted, disabled, onToggle, onToggleAll }) => {
  const count = group.permissions.filter((p) => granted.includes(p.key)).length;
  const all = count === group.permissions.length;
  const some = count > 0 && !all;
  const readKey = readKeyOf(group);
  const readLabel = group.permissions.find((p) => p.key === readKey)?.label;
  const Icon = MODULE_ICON[group.module] ?? KeyRound;

  return (
    <div className={`rounded-xl border overflow-hidden transition-colors ${count ? 'border-slate-700/80 bg-slate-950/40' : 'border-slate-800 bg-slate-950/20'}`}>
      <div className="flex items-center gap-3 px-4 py-3 border-b border-slate-800/80">
        <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${count ? 'bg-emerald-500/10 text-emerald-300' : 'bg-slate-800/80 text-slate-500'}`}>
          <Icon className="w-4 h-4" aria-hidden />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-100 truncate">{group.label}</p>
          <p className="text-2xs text-slate-500 tabular-nums">
            {count} of {group.permissions.length} on
          </p>
        </div>
        <button
          type="button"
          role="checkbox"
          aria-checked={some ? 'mixed' : all}
          aria-label={`All ${group.label} permissions`}
          title={all ? 'Turn all off' : 'Turn all on'}
          onClick={onToggleAll}
          disabled={disabled}
          className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors shrink-0 ${
            all || some ? 'bg-emerald-600 border-emerald-500 text-on-accent' : 'border-slate-600 bg-slate-900'
          } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-emerald-500'}`}
        >
          {all ? <Check className="w-3 h-3" strokeWidth={3} /> : some ? <Minus className="w-3 h-3" strokeWidth={3} /> : null}
        </button>
      </div>
      <div className="divide-y divide-slate-800/60">
        {visible.map((permission) => {
          const on = granted.includes(permission.key);
          const needsRead = readKey && permission.key !== readKey;
          return (
            <label
              key={permission.key}
              title={permission.key}
              className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${disabled ? 'cursor-default' : 'cursor-pointer hover:bg-slate-800/30'}`}
            >
              <div className="flex-1 min-w-0">
                <div className={`text-xs leading-snug ${on ? 'text-slate-100 font-medium' : 'text-slate-400'}`}>{permission.label}</div>
                {needsRead && readLabel && <div className="mt-0.5 text-2xs text-slate-600">Also turns on “{readLabel}”</div>}
              </div>
              <Switch checked={on} disabled={disabled} onChange={() => onToggle(permission.key)} label={permission.label} />
            </label>
          );
        })}
      </div>
    </div>
  );
};

export const Switch: React.FC<{ checked: boolean; disabled: boolean; onChange: () => void; label: string }> = ({ checked, disabled, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={onChange}
    disabled={disabled}
    className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${checked ? 'bg-emerald-600' : 'bg-slate-700'} ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
  >
    <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-on-accent shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
  </button>
);

export const fieldClass =
  'w-full h-9 bg-slate-950 border border-slate-800 rounded-lg px-3 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-500/15 disabled:opacity-60 transition-colors';

/** "18 of 25 permissions" with a bar. */
export const Coverage: React.FC<{ granted: number; total: number }> = ({ granted, total }) => {
  const pct = total ? Math.round((granted / total) * 100) : 0;
  return (
    <div className="flex items-center gap-3 min-w-[13rem]">
      <KeyRound className="w-4 h-4 text-slate-500 shrink-0" aria-hidden />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline justify-between gap-2 text-2xs">
          <span className="font-semibold text-slate-200 tabular-nums">
            {granted} of {total} permissions
          </span>
          <span className="text-slate-500 tabular-nums">{pct}%</span>
        </div>
        <div className="mt-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
          <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${pct}%` }} />
        </div>
      </div>
    </div>
  );
};

export const PermissionSearch: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => (
  <div className="relative flex-1 min-w-[12rem] max-w-sm">
    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" aria-hidden />
    <input
      type="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder="Find a permission"
      aria-label="Find a permission"
      className={`${fieldClass} h-8 pl-8 text-xs`}
    />
  </div>
);

export const NoMatch: React.FC = () => (
  <div className="py-14 text-center">
    <Search className="w-6 h-6 text-slate-600 mx-auto" aria-hidden />
    <p className="mt-2 text-xs text-slate-400">No permissions match.</p>
  </div>
);
