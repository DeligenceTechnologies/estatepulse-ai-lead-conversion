import React, { useEffect, useState } from 'react';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { useLocation } from 'react-router-dom';
import { ChevronRight, Menu, Sparkles } from 'lucide-react';
import { ProfileMenu } from '../auth/ProfileMenu';
import { DashboardSidebar, type NavGroup } from './DashboardSidebar';
import { ThemeToggle } from './ThemeToggle';
import { IconButton } from '../common/Button';
import { AssistantDock, DOCK_SPACE } from '../assistant/AssistantDock';
import { AccessNotice } from '../access/AccessNotice';
import { useAssistant } from '../assistant/AssistantProvider';

const COLLAPSED_KEY = 'ep_sidebar_collapsed';

/** Pages with a Save bar at the bottom, where the assistant's corner button would cover it or push Save off the end. */
const NO_CORNER_BUTTON = new Set(['roles', 'ai_settings']);

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

interface AppShellProps {
  groups: NavGroup[];
  activeId: string | undefined;
  onNavigate: (id: string) => void;
  children: React.ReactNode;
}

/**
 * The page frame shared by the owner and agent apps: a collapsible sidebar on
 * the left and a sticky navbar above the page.
 *
 * On large screens the sidebar sits beside the content and can collapse to an
 * icon rail (remembered per browser). Below `lg` it becomes a drawer the
 * navbar's menu button opens; any navigation closes it.
 */
export const AppShell: React.FC<AppShellProps> = ({ groups, activeId, onNavigate, children }) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const { pathname } = useLocation();
  useEffect(() => setMobileOpen(false), [pathname]);

  const toggleCollapsed = (): void =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, c ? '0' : '1');
      } catch {
        /* the choice just will not be remembered */
      }
      return !c;
    });

  const group = groups.find((g) => g.items.some((i) => i.id === activeId));
  const current = group?.items.find((i) => i.id === activeId);
  // The profile menu's Settings shortcut, offered only when the sidebar lists Settings.
  const hasSettings = groups.some((g) => g.items.some((i) => i.id === 'settings'));
  // Every page but the home page (which is the assistant) gets the header button and the chat in the corner.
  const assistant = useAssistant();
  const showAssistant = assistant.availability === 'ready' && activeId !== 'assistant';
  // Full-height editors with their own Save bar at the bottom: no corner button over it (the header's
  // Ask RealtyVA button still opens the chat), and no room kept for it.
  const showLauncher = showAssistant && !NO_CORNER_BUTTON.has(activeId ?? '');

  // relative: an absolutely placed child with no positioned parent (a screen-reader-only label or
  // table) is then clipped by this frame, instead of growing the document and giving the whole
  // window, sidebar included, a second scrollbar beside the page's own.
  return (
    <div className="relative flex h-screen bg-slate-950 text-slate-100 overflow-hidden font-sans selection:bg-emerald-500 selection:text-on-accent">
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-scrim backdrop-blur-[2px] lg:hidden" onClick={() => setMobileOpen(false)} />
      )}
      <DashboardSidebar
        groups={groups}
        activeId={activeId}
        onSelect={onNavigate}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggle={toggleCollapsed}
        onMobileClose={() => setMobileOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="sticky top-0 z-30 h-14 shrink-0 flex items-center justify-between gap-3 px-4 sm:px-6 bg-slate-900/90 backdrop-blur-xl border-b border-slate-800">
          <div className="flex items-center gap-2.5 flex-1 min-w-0">
            <IconButton className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu" icon={<Menu />} />
            {current && (
              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 min-w-0 text-xs">
                {group?.label && (
                  <>
                    <span className="hidden sm:inline text-slate-500 truncate">{group.label}</span>
                    <ChevronRight className="hidden sm:block w-3.5 h-3.5 text-slate-600 shrink-0" />
                  </>
                )}
                <span className="font-semibold text-slate-100 truncate">{current.label}</span>
              </nav>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Ask RealtyVA: opens the same chat panel as the icon in the corner. */}
            {showAssistant && (
              <button
                type="button"
                onClick={() => assistant.setDockOpen((o) => !o)}
                aria-expanded={assistant.dockOpen}
                aria-label="Ask RealtyVA"
                className="cursor-pointer mr-1.5 inline-flex items-center gap-2 h-9 rounded-full border border-slate-700 bg-slate-800/70 px-3 sm:px-4 text-sm font-semibold text-slate-200 hover:border-emerald-500/50 hover:text-white transition-colors"
              >
                <Sparkles className="w-4 h-4 text-emerald-400" aria-hidden />
                <span className="hidden sm:inline">Ask RealtyVA</span>
              </button>
            )}
            {/* Light/dark only; the rest of the look is in Settings → Appearance and the profile menu. */}
            <ThemeToggle />
            <div className="w-px h-6 bg-slate-800 mx-1" aria-hidden />
            <ProfileMenu onOpenSettings={hasSettings ? () => onNavigate('settings') : undefined} />
          </div>
        </header>
        <AccessNotice />

        {/* Every view renders its own heading and actions below the navbar. With the assistant's
            corner button showing, the bottom of the page keeps room for it, so nothing ends up under it. */}
        <main className={`app-canvas flex-1 overflow-y-auto custom-scrollbar ${showLauncher ? DOCK_SPACE : ''}`}>
          {/* One broken page shows a message; the sidebar still works, and moving to another page tries again. */}
          <ErrorBoundary resetKey={activeId}>{children}</ErrorBoundary>
        </main>
      </div>

      {showAssistant && <AssistantDock screen={current?.label} launcher={showLauncher} />}
    </div>
  );
};
