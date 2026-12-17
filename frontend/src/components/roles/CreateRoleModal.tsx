import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, FilePlus2, Plus, ShieldCheck } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { createRole, type PermissionGroup, type Role } from '../../utils/usersApi';
import { Button } from '../common/Button';
import { SheetError, SheetModal, useConfirmClose } from '../common/SheetModal';
import { Coverage, NoMatch, PermissionGroupCard, PermissionSearch, fieldClass, filterGroups, toggleGroup, togglePermission } from './permissionUi';

type Step = 'details' | 'permissions';

/**
 * Creating a role, in two steps: its name and what it starts from (blank, or a copy of a role that
 * exists), then what it may do. Nothing is saved until Create role; closing with anything filled in
 * asks first. The server checks role.create and the name again.
 */
export const CreateRoleModal: React.FC<{
  roles: Role[];
  groups: PermissionGroup[];
  onClose: () => void;
  onCreated: (role: Role) => void;
}> = ({ roles, groups, onClose, onCreated }) => {
  const allKeys = useMemo(() => groups.flatMap((g) => g.permissions.map((p) => p.key)), [groups]);
  const [step, setStep] = useState<Step>('details');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  /** A role id to copy, or '' for blank. */
  const [base, setBase] = useState('');
  const [permissions, setPermissions] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = Boolean(name.trim() || description.trim() || base || permissions.length);
  const requestClose = useConfirmClose(dirty, onClose);

  const keysOf = (roleId: string): string[] => {
    const role = roles.find((r) => r.id === roleId);
    if (!role) return [];
    return role.isSystem ? [...allKeys] : role.permissions.filter((p) => allKeys.includes(p));
  };

  const pickBase = (roleId: string): void => {
    setBase(roleId);
    setPermissions(roleId ? keysOf(roleId) : []);
  };

  const checkName = (): boolean => {
    const n = name.trim();
    if (!n) {
      setNameError('Give the role a name.');
      return false;
    }
    if (roles.some((r) => r.name.toLowerCase() === n.toLowerCase())) {
      setNameError(`A role named "${n}" already exists.`);
      return false;
    }
    setNameError(null);
    return true;
  };

  const next = (e?: React.FormEvent): void => {
    e?.preventDefault();
    if (checkName()) setStep('permissions');
  };

  const create = async (): Promise<void> => {
    if (!checkName()) {
      setStep('details');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const role = await createRole({ name: name.trim(), description: description.trim() || undefined, permissions });
      onCreated(role);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const visible = filterGroups(groups, permissions, query, 'all');

  return (
    <SheetModal
      wide
      dirty={dirty}
      onClose={onClose}
      title="Create a role"
      subtitle={step === 'details' ? 'Step 1 of 2 · Name it and pick a starting point' : 'Step 2 of 2 · Choose what this role can do'}
      icon={
        <span className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
          <Plus className="w-4 h-4" aria-hidden />
        </span>
      }
    >
      <Stepper step={step} onDetails={() => setStep('details')} onPermissions={() => next()} />

      {step === 'details' ? (
        <form onSubmit={next} className="space-y-5">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <div>
              <label htmlFor="new-role-name" className="block text-xs font-medium text-slate-400 mb-1.5">
                Role name
              </label>
              <input
                id="new-role-name"
                className={`${fieldClass} ${nameError ? 'border-rose-500/60' : ''}`}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                }}
                placeholder="e.g. Team Lead"
                maxLength={100}
                autoFocus
                aria-invalid={Boolean(nameError)}
                aria-describedby={nameError ? 'new-role-name-error' : undefined}
              />
              {nameError && (
                <p id="new-role-name-error" className="mt-1.5 text-2xs text-rose-300">
                  {nameError}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="new-role-description" className="block text-xs font-medium text-slate-400 mb-1.5">
                Description <span className="text-slate-600">(optional)</span>
              </label>
              <input
                id="new-role-description"
                className={fieldClass}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this role for?"
                maxLength={500}
              />
            </div>
          </div>

          <div>
            <p className="text-xs font-medium text-slate-400 mb-2">Start from</p>
            <div role="radiogroup" aria-label="Start from" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <BaseOption
                selected={base === ''}
                onSelect={() => pickBase('')}
                icon={<FilePlus2 className="w-4 h-4" />}
                title="Blank"
                text="No permissions. Pick each one yourself."
              />
              {roles.map((r) => (
                <BaseOption
                  key={r.id}
                  selected={base === r.id}
                  onSelect={() => pickBase(r.id)}
                  icon={r.isSystem ? <ShieldCheck className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  title={`Copy of ${r.name}`}
                  text={`${r.isSystem ? allKeys.length : r.permissions.length} of ${allKeys.length} permissions. Adjust in the next step.`}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-800/80">
            <Button type="button" variant="ghost" className="mt-3" onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" className="mt-3">
              Next: permissions <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-3">
            <Coverage granted={permissions.length} total={allKeys.length} />
            <PermissionSearch value={query} onChange={setQuery} />
            <div className="ml-auto flex items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => setPermissions([...allKeys])} disabled={saving || permissions.length === allKeys.length}>
                Select all
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setPermissions([])} disabled={saving || permissions.length === 0}>
                Clear
              </Button>
            </div>
          </div>

          <div className="max-h-[52vh] overflow-y-auto custom-scrollbar -mx-1 px-1">
            {visible.length === 0 ? (
              <NoMatch />
            ) : (
              <div className="grid gap-3 md:grid-cols-2 items-start">
                {visible.map(({ group, permissions: shown }) => (
                  <PermissionGroupCard
                    key={group.module}
                    group={group}
                    visible={shown}
                    granted={permissions}
                    disabled={saving}
                    onToggle={(key) => setPermissions((p) => togglePermission(p, group, key))}
                    onToggleAll={() => setPermissions((p) => toggleGroup(p, group))}
                  />
                ))}
              </div>
            )}
          </div>

          {error && <SheetError message={error} />}

          <div className="flex items-center gap-2 pt-3 border-t border-slate-800/80">
            <Button variant="ghost" onClick={() => setStep('details')} disabled={saving}>
              <ArrowLeft className="w-4 h-4" /> Back
            </Button>
            <span className="ml-auto hidden sm:inline text-2xs text-slate-500">
              {permissions.length === 0 ? 'No permissions yet: members with only this role will see very little.' : `${name.trim()} · ${permissions.length} permissions`}
            </span>
            <Button onClick={() => void create()} loading={saving}>
              <Check className="w-4 h-4" /> Create role
            </Button>
          </div>
        </div>
      )}
    </SheetModal>
  );
};

const Stepper: React.FC<{ step: Step; onDetails: () => void; onPermissions: () => void }> = ({ step, onDetails, onPermissions }) => {
  const items: { id: Step; label: string; onClick: () => void }[] = [
    { id: 'details', label: 'Details', onClick: onDetails },
    { id: 'permissions', label: 'Permissions', onClick: onPermissions },
  ];
  const at = items.findIndex((i) => i.id === step);
  return (
    <ol className="flex items-center gap-2">
      {items.map((item, i) => {
        const done = i < at;
        const current = i === at;
        return (
          <li key={item.id} className="flex items-center gap-2 flex-1 last:flex-none">
            <button
              type="button"
              onClick={item.onClick}
              aria-current={current ? 'step' : undefined}
              className="flex items-center gap-2 cursor-pointer group"
            >
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-2xs font-bold transition-colors ${
                  current ? 'bg-emerald-500 text-on-accent' : done ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-500'
                }`}
              >
                {done ? <Check className="w-3 h-3" strokeWidth={3} /> : i + 1}
              </span>
              <span className={`text-xs font-medium ${current ? 'text-white' : 'text-slate-500 group-hover:text-slate-300'}`}>{item.label}</span>
            </button>
            {i < items.length - 1 && <span className={`flex-1 h-px ${done ? 'bg-emerald-500/40' : 'bg-slate-800'}`} aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
};

const BaseOption: React.FC<{ selected: boolean; onSelect: () => void; icon: React.ReactNode; title: string; text: string }> = ({ selected, onSelect, icon, title, text }) => (
  <button
    type="button"
    role="radio"
    aria-checked={selected}
    onClick={onSelect}
    className={`flex items-start gap-3 text-left rounded-xl border p-3 transition-colors cursor-pointer ${
      selected ? 'border-emerald-500/50 bg-emerald-500/5 ring-1 ring-emerald-500/20' : 'border-slate-800 hover:border-slate-700'
    }`}
  >
    <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${selected ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-400'}`} aria-hidden>
      {icon}
    </span>
    <span className="min-w-0">
      <span className="block text-sm font-semibold text-slate-100 truncate">{title}</span>
      <span className="mt-0.5 block text-2xs leading-relaxed text-slate-500">{text}</span>
    </span>
  </button>
);
