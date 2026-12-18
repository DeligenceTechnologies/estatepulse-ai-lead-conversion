import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronRight, Loader2, Lock, Pencil, Plus, RotateCcw, Save, Search, Shield, ShieldCheck, Trash2, Users, X } from 'lucide-react';
import { toast } from 'react-toastify';
import { ApiError, messageFor } from '../../lib/api';
import { confirmToast } from '../../lib/toast';
import { useUnsavedChanges } from '../../lib/useUnsavedChanges';
import { useAuth } from '../../context/AuthContext';
import { deleteRole, listPermissionGroups, listRoles, updateRole, type PermissionGroup, type Role } from '../../utils/usersApi';
import { Button } from '../common/Button';
import { CreateRoleModal } from '../roles/CreateRoleModal';
import { PermissionMatrix, fieldClass, toggleGroup, togglePermission } from '../roles/permissionUi';
import { pathForView } from '../../context/appViews';

/** What the editor holds for the chosen role. */
interface Draft {
  name: string;
  description: string;
  permissions: string[];
}

const draftFor = (role: Role | null): Draft => ({
  name: role?.name ?? '',
  description: role?.description ?? '',
  permissions: role ? [...role.permissions] : [],
});

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((p) => b.includes(p));

/** Lead assignment finds the Agent role by its name (the server keeps it), so it cannot be renamed or deleted. */
const isAgentRole = (role: Role | null): boolean => !!role && !role.isSystem && role.name.trim().toLowerCase() === 'agent';

/**
 * Roles & permissions: a few figures on top, the roles on the left (with a search), and the chosen
 * one on the right: who has it and a matrix of what it allows, area by area (View / Create / Edit /
 * Delete, plus the actions that fit no column). A new role is made in its own dialog (CreateRoleModal). The Owner role is the system role,
 * every permission and never editable, shown locked.
 *
 * Controls follow role.create / role.update / role.delete; the server checks each of them regardless.
 */
export const RolesView: React.FC = () => {
  const { can, refreshSession, roles: myRoles } = useAuth();
  const canCreate = can('role.create');
  const canUpdate = can('role.update');
  const canDelete = can('role.delete');

  const [roles, setRoles] = useState<Role[]>([]);
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(draftFor(null));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** Phones show one pane at a time. */
  const [mobileEditor, setMobileEditor] = useState(false);
  const [roleQuery, setRoleQuery] = useState('');
  /** The name and description fields open on demand. */
  const [editingDetails, setEditingDetails] = useState(false);

  const load = useCallback(async (): Promise<Role[]> => {
    try {
      const [nextRoles, nextGroups] = await Promise.all([listRoles(), listPermissionGroups()]);
      setRoles(nextRoles);
      setGroups(nextGroups);
      setForbidden(false);
      setLoadError(null);
      return nextRoles;
    } catch (e) {
      const isForbidden = e instanceof ApiError && e.code === 'FORBIDDEN';
      setForbidden(isForbidden);
      setLoadError(isForbidden ? null : messageFor(e));
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load().then((loaded) => {
      // Open the first editable role, else the Owner role, so the page is never blank.
      const first = loaded.find((r) => !r.isSystem) ?? loaded[0];
      if (first) {
        setSelectedId(first.id);
        setDraft(draftFor(first));
      }
    });
  }, [load]);

  const selected = roles.find((r) => r.id === selectedId) ?? null;
  const isOwnerRole = selected?.isSystem ?? false;
  const agentRole = isAgentRole(selected);
  const readOnly = isOwnerRole || !canUpdate;

  const allKeys = useMemo(() => groups.flatMap((g) => g.permissions.map((p) => p.key)), [groups]);
  /** The Owner role stores no permissions: it simply has them all. */
  const shownPermissions = useMemo(() => (isOwnerRole ? allKeys : draft.permissions), [isOwnerRole, allKeys, draft.permissions]);
  const shownRoles = useMemo(() => {
    const q = roleQuery.trim().toLowerCase();
    return q ? roles.filter((r) => r.name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q)) : roles;
  }, [roles, roleQuery]);

  const dirty =
    selected !== null &&
    !isOwnerRole &&
    (draft.name.trim() !== selected.name || draft.description.trim() !== (selected.description ?? '') || !sameSet(draft.permissions, selected.permissions));

  const confirmDiscard = async (): Promise<boolean> => !dirty || confirmToast('You have unsaved changes to this role. Discard them?', 'Discard');
  // Switching roles asks above; leaving the page or closing the tab asks here.
  useUnsavedChanges(dirty, 'You have unsaved changes to this role. Leave without saving them?');

  const open = (role: Role): void => {
    setSelectedId(role.id);
    setDraft(draftFor(role));
    setError(null);
    setEditingDetails(false);
    setMobileEditor(true);
  };

  const select = async (role: Role): Promise<void> => {
    if (role.id === selectedId) return setMobileEditor(true);
    if (await confirmDiscard()) open(role);
  };

  const startNew = async (): Promise<void> => {
    if (await confirmDiscard()) {
      if (selected) setDraft(draftFor(selected));
      setCreating(true);
    }
  };

  const onCreated = async (role: Role): Promise<void> => {
    setCreating(false);
    const loaded = await load();
    open(loaded.find((r) => r.id === role.id) ?? role);
    toast.success(`Role "${role.name}" created.`);
  };

  const setPermissions = (next: string[]): void => setDraft((d) => ({ ...d, permissions: next }));

  const handleSave = async (): Promise<void> => {
    if (!selected) return;
    const name = draft.name.trim();
    if (!name) return setError('Give the role a name.');
    if (roles.some((r) => r.id !== selected.id && r.name.toLowerCase() === name.toLowerCase())) return setError(`A role named "${name}" already exists.`);
    // Editing a role you hold can take access away from you too: say which, before it happens.
    const mine = myRoles.some((r) => r.id === selected.id);
    const dropped = selected.permissions.filter((p) => !draft.permissions.includes(p));
    if (mine && dropped.length > 0) {
      const names = groups.flatMap((g) => g.permissions).filter((p) => dropped.includes(p.key)).map((p) => `"${p.label}"`);
      const ok = await confirmToast(
        `You have this role. Saving removes ${names.join(', ')} from it, so you may lose that access too (unless another of your roles gives it).`,
        'Save anyway',
      );
      if (!ok) return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await updateRole(selected.id, { name, description: draft.description.trim(), permissions: draft.permissions });
      await load();
      setDraft(draftFor(saved));
      setEditingDetails(false);
      toast.success('Role saved.');
      // Editing your own role changes what you may do right now.
      if (myRoles.some((r) => r.id === saved.id)) void refreshSession();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!selected) return;
    if (!(await confirmToast(`Delete the "${selected.name}" role? This cannot be undone.`, 'Delete'))) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteRole(selected.id);
      const loaded = await load();
      const next = loaded.find((r) => !r.isSystem) ?? loaded[0] ?? null;
      setSelectedId(next?.id ?? null);
      setDraft(draftFor(next));
      toast.success(`Role "${selected.name}" deleted.`);
      setMobileEditor(false);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setDeleting(false);
    }
  };

  const busy = saving || deleting;
  const total = allKeys.length;
  const granted = shownPermissions.filter((p) => allKeys.includes(p)).length;

  if (forbidden) {
    return (
      <div className="p-4 sm:p-6">
        <Header canCreate={false} onNew={() => undefined} />
        <div className="mt-4 bg-slate-900/80 border border-slate-800 rounded-2xl p-10 text-center space-y-3">
          <ShieldCheck className="w-6 h-6 text-slate-600 mx-auto" />
          <p className="text-xs text-slate-400">Your role does not include viewing roles. Ask your organization owner if you need access.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col gap-4 p-4 sm:p-6 text-slate-100">
      <Header canCreate={canCreate && !loading} onNew={() => void startNew()} />

      {loadError && (
        <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
          <div className="text-xs text-rose-200 flex-1">{loadError}</div>
          <Button variant="danger-soft" size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      )}

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[18rem_minmax(0,1fr)] gap-4">
        {/* All roles */}
        <aside className={`${mobileEditor ? 'hidden lg:flex' : 'flex'} flex-col min-h-0 bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden`}>
          <div className="px-4 pt-3 pb-3 border-b border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">All roles</h3>
              <span className="text-2xs font-semibold text-slate-300 bg-slate-800 rounded-full px-2 py-0.5 tabular-nums">{roles.length}</span>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" aria-hidden />
              <input
                type="search"
                value={roleQuery}
                onChange={(e) => setRoleQuery(e.target.value)}
                placeholder="Search roles"
                aria-label="Search roles"
                className={`${fieldClass} h-8 pl-8 text-xs`}
              />
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2 space-y-1">
            {loading ? (
              Array.from({ length: 4 }, (_, i) => <div key={i} className="h-14 rounded-xl bg-slate-800/40 animate-pulse" />)
            ) : shownRoles.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">No role matches.</p>
            ) : (
              shownRoles.map((role) => <RoleListItem key={role.id} role={role} active={role.id === selectedId} onClick={() => void select(role)} />)
            )}
          </div>
          {canCreate && !loading && (
            <div className="p-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => void startNew()}
                className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 py-2 text-xs font-medium text-slate-400 hover:text-emerald-300 hover:border-emerald-500/50 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden />
                New role
              </button>
            </div>
          )}
        </aside>

        {/* The chosen role */}
        <section className={`${mobileEditor ? 'flex' : 'hidden lg:flex'} flex-col min-h-0 bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden`}>
          {loading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-5 h-5 text-slate-500 animate-spin" />
            </div>
          ) : !selected ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-10 text-center">
              <Shield className="w-7 h-7 text-slate-600" />
              <p className="text-xs text-slate-400 max-w-xs">Choose a role to see its permissions{canCreate ? ', or create a new one.' : '.'}</p>
            </div>
          ) : (
            <>
              {/* Who it is and who has it */}
              <div className="shrink-0 px-5 py-3.5 border-b border-slate-800 space-y-3">
                <Button variant="ghost" size="sm" className="lg:hidden -ml-2" onClick={() => setMobileEditor(false)} icon={<ArrowLeft />}>
                  All roles
                </Button>
                <div className="flex flex-wrap items-start gap-3">
                  <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isOwnerRole ? 'bg-emerald-600/20 text-emerald-300' : 'bg-slate-800 text-slate-300'}`}>
                    {isOwnerRole ? <ShieldCheck className="w-5 h-5" /> : <Shield className="w-5 h-5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-semibold text-white truncate">{draft.name.trim() || selected.name}</h3>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-2xs font-semibold ${
                          isOwnerRole ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {isOwnerRole && <Lock className="w-3 h-3" aria-hidden />}
                        {isOwnerRole || agentRole ? 'Built-in' : 'Custom'}
                      </span>
                      {!readOnly && !editingDetails && (
                        <button
                          type="button"
                          onClick={() => setEditingDetails(true)}
                          className="inline-flex items-center gap-1 text-2xs font-medium text-slate-400 hover:text-emerald-300 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" aria-hidden /> Edit
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3.5 h-3.5" aria-hidden />
                        {selected._count.users} {selected._count.users === 1 ? 'member' : 'members'}
                      </span>
                      {can('user.read') && (
                        <Link to={pathForView('agents')} className="font-semibold text-emerald-400 hover:text-emerald-300">
                          Manage
                        </Link>
                      )}
                      {(isOwnerRole ? 'Every permission, always.' : draft.description.trim()) && (
                        <>
                          <span className="text-slate-600" aria-hidden>
                            ·
                          </span>
                          <span className="truncate">{isOwnerRole ? 'Every permission, always.' : draft.description.trim()}</span>
                        </>
                      )}
                    </p>
                  </div>

                  {!isOwnerRole && (
                    <div className="flex items-center gap-2 shrink-0">
                      {canDelete && !agentRole && (
                        <Button
                          variant="danger-soft"
                          size="sm"
                          onClick={() => void handleDelete()}
                          disabled={busy || selected._count.users > 0}
                          loading={deleting}
                          aria-label="Delete role"
                          title={selected._count.users > 0 ? `Assigned to ${selected._count.users} member(s). Remove it from them first.` : 'Delete this role'}
                          icon={<Trash2 />}
                        />
                      )}
                      {!readOnly && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => { setDraft(draftFor(selected)); setEditingDetails(false); }} disabled={busy || !dirty} icon={<RotateCcw />}>
                            Discard
                          </Button>
                          <Button size="sm" onClick={() => void handleSave()} disabled={busy || !dirty || !draft.name.trim()} loading={saving} icon={<Save />}>
                            Save
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {editingDetails && !readOnly && (
                  <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] gap-3">
                    <div>
                      <label htmlFor="role-name" className="block text-xs font-medium text-slate-400 mb-1.5">
                        Role name
                      </label>
                      <input
                        id="role-name"
                        className={fieldClass}
                        value={draft.name}
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                        placeholder="e.g. Team Lead"
                        maxLength={100}
                        disabled={busy || agentRole}
                        title={agentRole ? 'Lead assignment finds agents by this name, so it stays "Agent".' : undefined}
                      />
                    </div>
                    <div>
                      <label htmlFor="role-description" className="block text-xs font-medium text-slate-400 mb-1.5">
                        Description
                      </label>
                      <input
                        id="role-description"
                        className={fieldClass}
                        value={draft.description}
                        onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                        placeholder="What is this role for?"
                        maxLength={500}
                        disabled={busy}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Permission matrix */}
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
                <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-2">
                  <div>
                    <h4 className="text-sm font-semibold text-white">Permissions</h4>
                    <p className="text-2xs text-slate-500 tabular-nums">
                      {granted} of {total} allowed
                      {dirty && <span className="ml-2 text-amber-300">· Unsaved changes</span>}
                    </p>
                  </div>
                  {!readOnly && (
                    <div className="flex items-center gap-1.5">
                      <Button variant="ghost" size="sm" onClick={() => setPermissions([...allKeys])} disabled={busy || granted === total}>
                        Select all
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setPermissions([])} disabled={busy || granted === 0}>
                        Clear
                      </Button>
                    </div>
                  )}
                </div>
                {error && (
                  <div role="alert" className="mx-5 mb-3 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
                    <div className="text-xs text-rose-200 leading-relaxed flex-1">{error}</div>
                    <button onClick={() => setError(null)} aria-label="Dismiss" className="text-rose-300 hover:text-rose-100 cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <div className="px-2 pb-2">
                  <PermissionMatrix
                    groups={groups}
                    granted={shownPermissions}
                    disabled={readOnly || busy}
                    onToggle={(group, key) => setPermissions(togglePermission(draft.permissions, group, key))}
                    onToggleAll={(group) => setPermissions(toggleGroup(draft.permissions, group))}
                  />
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {creating && <CreateRoleModal roles={roles} groups={groups} onClose={() => setCreating(false)} onCreated={(role) => void onCreated(role)} />}
    </div>
  );
};

const Header: React.FC<{ canCreate: boolean; onNew: () => void }> = ({ canCreate, onNew }) => (
  <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
    <div>
      <h2 className="text-xl font-bold text-white tracking-tight">Roles &amp; permissions</h2>
      <p className="text-xs text-slate-400">Decide what each person can see and do.</p>
    </div>
    {canCreate && (
      <Button onClick={onNew} icon={<Plus />}>
        Add role
      </Button>
    )}
  </div>
);

const RoleListItem: React.FC<{ role: Role; active: boolean; onClick: () => void }> = ({ role, active, onClick }) => (
  <button
    onClick={onClick}
    aria-current={active ? 'true' : undefined}
    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer border ${
      active ? 'bg-emerald-500/10 border-emerald-500/30' : 'border-transparent hover:bg-slate-800/60'
    }`}
  >
    <span className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${role.isSystem ? 'bg-emerald-600/20 text-emerald-300' : 'bg-slate-800 text-slate-400'}`}>
      {role.isSystem ? <ShieldCheck className="w-4 h-4" /> : <Shield className="w-4 h-4" />}
    </span>
    <span className="flex-1 min-w-0">
      <span className="flex items-center gap-1.5">
        <span className={`text-sm font-semibold truncate ${active ? 'text-emerald-200' : 'text-slate-100'}`}>{role.name}</span>
        {role.isSystem && <Lock className="w-3 h-3 text-slate-500 shrink-0" aria-label="Built-in" />}
      </span>
      <span className="block text-2xs text-slate-500">
        {role._count.users} {role._count.users === 1 ? 'member' : 'members'}
      </span>
    </span>
    <ChevronRight className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-400' : 'text-slate-600'}`} />
  </button>
);
