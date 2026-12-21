import React, { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { createRole, type PermissionGroup, type Role } from '../../utils/usersApi';
import { Button } from '../common/Button';
import { SheetError, SheetModal, useConfirmClose } from '../common/SheetModal';
import { fieldClass } from './permissionUi';

/**
 * Creating a role in one step: a name, an optional description, and what it starts from (blank, or a
 * copy of a role that exists). Its permissions are then changed on the Roles screen, which opens it
 * right after, like any other role. The server checks role.create, the name, and that nobody copies
 * in more access than they hold.
 */
export const CreateRoleModal: React.FC<{
  roles: Role[];
  groups: PermissionGroup[];
  onClose: () => void;
  onCreated: (role: Role) => void;
}> = ({ roles, groups, onClose, onCreated }) => {
  const allKeys = useMemo(() => groups.flatMap((g) => g.permissions.map((p) => p.key)), [groups]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  /** A role id to copy, or '' for blank. */
  const [base, setBase] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = Boolean(name.trim() || description.trim() || base);
  const requestClose = useConfirmClose(dirty, onClose);

  /** What a copy starts with: the Owner role has every permission, any other its own list. */
  const permissionsOf = (roleId: string): string[] => {
    const role = roles.find((r) => r.id === roleId);
    if (!role) return [];
    return role.isSystem ? [...allKeys] : role.permissions.filter((p) => allKeys.includes(p));
  };

  const checkName = (): boolean => {
    const n = name.trim();
    if (!n) {
      setNameError('Give the role a name.');
      return false;
    }
    if (roles.some((r) => r.name.trim().toLowerCase() === n.toLowerCase())) {
      setNameError(`A role named "${n}" already exists.`);
      return false;
    }
    setNameError(null);
    return true;
  };

  const create = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving || !checkName()) return;
    setSaving(true);
    setError(null);
    try {
      const role = await createRole({ name: name.trim(), description: description.trim() || undefined, permissions: permissionsOf(base) });
      onCreated(role);
    } catch (err) {
      setError(messageFor(err));
      setSaving(false);
    }
  };

  const options = [{ id: '', label: 'Blank', count: 0 }, ...roles.map((r) => ({ id: r.id, label: r.name, count: permissionsOf(r.id).length }))];

  return (
    <SheetModal dirty={dirty} onClose={onClose} title="New role" subtitle="You can change its permissions after.">
      <form onSubmit={(e) => void create(e)} className="space-y-4">
        <div>
          <label htmlFor="new-role-name" className="block text-xs font-medium text-slate-300 mb-1.5">
            Name
          </label>
          <input
            id="new-role-name"
            className={`${fieldClass} ${nameError ? '!border-rose-500/60' : ''}`}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (nameError) setNameError(null);
            }}
            placeholder="e.g. Team Lead"
            maxLength={100}
            autoFocus
            disabled={saving}
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'new-role-name-error' : undefined}
          />
          {nameError && (
            <p id="new-role-name-error" role="alert" className="mt-1.5 text-2xs text-rose-300">
              {nameError}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="new-role-description" className="block text-xs font-medium text-slate-300 mb-1.5">
            Description <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <input
            id="new-role-description"
            className={fieldClass}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this role for?"
            maxLength={500}
            disabled={saving}
          />
        </div>

        <div>
          <span id="new-role-base" className="block text-xs font-medium text-slate-300 mb-1.5">
            Start from
          </span>
          <div role="radiogroup" aria-labelledby="new-role-base" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {options.map((o) => {
              const on = base === o.id;
              return (
                <button
                  key={o.id || 'blank'}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setBase(o.id)}
                  disabled={saving}
                  className={`relative flex flex-col items-start rounded-xl border px-3 py-2.5 text-left transition-colors cursor-pointer disabled:cursor-not-allowed ${
                    on ? 'border-emerald-500/60 bg-emerald-500/10 ring-1 ring-emerald-500/30' : 'border-slate-800 bg-slate-950/40 hover:border-slate-700'
                  }`}
                >
                  <span className={`text-xs font-semibold truncate max-w-full pr-5 ${on ? 'text-white' : 'text-slate-200'}`}>{o.label}</span>
                  <span className="text-2xs text-slate-500 tabular-nums">
                    {o.count} of {allKeys.length} permissions
                  </span>
                  {on && (
                    <span className="absolute top-2 right-2 w-4 h-4 rounded-full bg-emerald-600 text-on-accent flex items-center justify-center" aria-hidden>
                      <Check className="w-2.5 h-2.5" strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {error && <SheetError message={error} />}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800/80">
          <Button type="button" variant="ghost" onClick={requestClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Create role
          </Button>
        </div>
      </form>
    </SheetModal>
  );
};
