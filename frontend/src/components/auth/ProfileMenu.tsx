import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  ChevronDown,
  KeyRound,
  Loader2,
  LogOut,
  MonitorSmartphone,
  Palette,
  Settings,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { displayName, initialsFor, useAuth } from '../../context/AuthContext';
import { messageFor } from '../../lib/api';
import { confirmToast } from '../../lib/toast';
import { Drawer } from '../calendar/shared/Drawer';
import { AppearanceSettings } from '../settings/AppearanceSettings';
import { ChangePasswordModal } from './ChangePasswordModal';

const item =
  'w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-300 hover:text-emerald-300 hover:bg-emerald-500/5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed';

/**
 * The signed-in user's menu at the right of the navbar: who they are, their
 * roles and office, and the account actions. There is one app for everyone, so
 * nothing to switch between: what their roles allow is all in the sidebar.
 *
 * `onOpenSettings` is given only where the shell has a Settings page the user
 * may open (the same one the sidebar lists), so the shortcut never offers a
 * page the sidebar does not.
 */
export const ProfileMenu: React.FC<{ onOpenSettings?: () => void }> = ({ onOpenSettings }) => {
  const { user, organization, roleName, logout, logoutAll } = useAuth();
  const [open, setOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  // Stable, so the drawer's focus effect runs once per opening.
  const closeAppearance = useCallback(() => setAppearanceOpen(false), []);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const signOutEverywhere = async (): Promise<void> => {
    if (!(await confirmToast('Sign out on all devices, including this one?', 'Sign out'))) return;
    setBusy(true);
    try {
      await logoutAll();
    } catch (err) {
      toast.error(messageFor(err));
      setBusy(false);
    }
  };

  const subtitle = roleName;

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-emerald-500/5 cursor-pointer transition-colors"
      >
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-xs font-bold text-on-accent">
          {initialsFor(user)}
        </div>
        <div className="hidden md:block text-left max-w-[160px]">
          <p className="text-xs font-semibold text-slate-100 leading-none truncate">{displayName(user)}</p>
          {subtitle && (
            <p className="text-2xs text-emerald-400 font-medium mt-1 leading-none truncate flex items-center gap-1">
              {subtitle}
            </p>
          )}
        </div>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-500 hidden md:block transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1.5 w-64 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl overflow-hidden z-50"
        >
          <div className="px-3 py-2.5 border-b border-slate-800">
            <p className="text-sm font-semibold text-slate-100 truncate">{displayName(user)}</p>
            <p className="text-2xs text-slate-500 truncate">{user?.email}</p>
            <p className="text-2xs text-slate-500 truncate mt-0.5">
              {roleName} · {organization?.name}
            </p>
          </div>

          <div className="py-1">
            {onOpenSettings && (
              <button
                type="button"
                role="menuitem"
                className={item}
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              >
                <Settings className="w-3.5 h-3.5" /> Settings
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setOpen(false);
                setAppearanceOpen(true);
              }}
            >
              <Palette className="w-3.5 h-3.5" /> Appearance
            </button>
            {/* The public product guide, in a new tab so the app stays where it was. */}
            <a
              href="/guide"
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              className={item}
              onClick={() => setOpen(false)}
            >
              <BookOpen className="w-3.5 h-3.5" /> Product guide
            </a>
            <button
              type="button"
              role="menuitem"
              className={item}
              onClick={() => {
                setOpen(false);
                setChangingPassword(true);
              }}
            >
              <KeyRound className="w-3.5 h-3.5" /> Change password
            </button>
            <button
              type="button"
              role="menuitem"
              className={item}
              disabled={busy}
              onClick={() => void signOutEverywhere()}
            >
              <MonitorSmartphone className="w-3.5 h-3.5" /> {busy ? 'Signing out…' : 'Sign out on all devices'}
            </button>
          </div>

          <div className="border-t border-slate-800 py-1">
            <button
              type="button"
              role="menuitem"
              onClick={logout}
              disabled={busy}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogOut className="w-3.5 h-3.5" />}
              Sign out
            </button>
          </div>
        </div>
      )}
      {changingPassword && <ChangePasswordModal onClose={() => setChangingPassword(false)} />}
      {/* In both shells: an agent has no Settings page, but chooses their own look.
          Portalled to <body>, like ChangePasswordModal: the navbar's
          backdrop-filter would otherwise trap the fixed overlay inside it. */}
      {appearanceOpen &&
        createPortal(
          <Drawer
            icon={Palette}
            title="Appearance"
            hint="Theme, brand color and buttons. Changes apply instantly."
            width="xl"
            onClose={closeAppearance}
          >
            <AppearanceSettings />
          </Drawer>,
          document.body,
        )}
    </div>
  );
};
