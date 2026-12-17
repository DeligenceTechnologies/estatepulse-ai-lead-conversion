import React from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { CalendarCheck, Clock, LayoutDashboard, LifeBuoy, MessageSquare, Gauge, Sparkles, Users } from 'lucide-react';
import { AssistantHome } from '../assistant/AssistantHome';
import { useAssistant } from '../assistant/AssistantProvider';
import { AppShell } from '../layout/AppShell';
import { SupportView } from '../views/SupportView';
import { AiUsageView } from '../views/AiUsageView';
import { useAuth } from '../../context/AuthContext';
import { GUIDE_ITEM } from '../layout/Sidebar';
import { useSupportUnread } from '../../utils/useSupportUnread';
import type { NavItem } from '../layout/DashboardSidebar';
import { AgentAppointments } from './AgentAppointments';
import { AgentAvailability } from './AgentAvailability';
import { AgentConversations } from './AgentConversations';
import { AgentDashboard } from './AgentDashboard';
import { AgentLeads } from './AgentLeads';

type AgentView = 'assistant' | 'dashboard' | 'leads' | 'conversations' | 'appointments' | 'availability' | 'support' | 'ai-usage';

const NAV_ITEMS: Array<NavItem & { id: AgentView }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'Your day at a glance: new leads, calls and meetings' },
  { id: 'leads', label: 'My Leads', icon: Users, hint: 'Leads assigned to you, with status and next step' },
  { id: 'conversations', label: 'Conversations', icon: MessageSquare, hint: 'SMS and email threads with your leads' },
  { id: 'appointments', label: 'Appointments', icon: CalendarCheck, hint: 'Meetings booked with your leads' },
  { id: 'availability', label: 'My Availability', icon: Clock, hint: 'The hours leads can book you' },
];

/** The home page. Listed only while the assistant can be used; its page sends anyone else to the dashboard. */
const ASSISTANT_ITEM: NavItem & { id: AgentView } = { id: 'assistant', label: 'Ask RealtyVA', icon: Sparkles, hint: 'Ask questions about your leads in plain English' };
const SUPPORT_ITEM: NavItem & { id: AgentView } = { id: 'support', label: 'Help & Support', icon: LifeBuoy, hint: 'Ask the RealtyVA team for help and follow your requests' };
/** Their own AI token usage, and which AI the office runs on; for anyone who may use Ask RealtyVA. */
const AI_USAGE_ITEM: NavItem & { id: AgentView } = { id: 'ai-usage', label: 'AI Usage', icon: Gauge, hint: 'Requests and tokens used by Ask RealtyVA' };
const ROUTES = [ASSISTANT_ITEM, ...NAV_ITEMS, AI_USAGE_ITEM, SUPPORT_ITEM];

/**
 * The whole application for someone whose role is `agent`.
 *
 * A separate shell from the owner's App, rather than a set of role checks
 * threaded through it. The owner's sidebar is a list of things an agent may not
 * do — the roster, lead sources, integrations, AI settings — so hiding them one
 * by one would leave the owner experience one forgotten check away from
 * leaking, and every future view added to that sidebar would have to remember.
 * This shell can only render what is on it.
 *
 * The chrome is the same AppShell (navbar + DashboardSidebar) the owner gets,
 * so the two do not feel like different products. What it leaves out is everything an agent has no business seeing —
 * the demo controls, the webhook tester, and every owner-only destination.
 *
 * The server is still the boundary: every route behind the owner's screens is
 * guarded by OwnerGuard and answers an agent 403 whatever the UI shows.
 */
export const AgentApp: React.FC = () => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { availability } = useAssistant();
  const supportUnread = useSupportUnread();
  const { can } = useAuth();
  const aiUsage = can('assistant.use');
  // The URL is the active view, as in the owner shell (AppContext). Paths are
  // shared with the owner's (/leads, /appointments); which shell answers them is
  // decided by role in Root, not by the path.
  const view = ROUTES.find((item) => pathname === `/${item.id}`)?.id;
  if (!view || (view === 'ai-usage' && !aiUsage)) return <Navigate to="/dashboard" replace />;

  return (
    <AppShell
      groups={[...(availability === 'ready' ? [{ items: [ASSISTANT_ITEM] }] : []), { label: 'My Workspace', items: aiUsage ? [...NAV_ITEMS, AI_USAGE_ITEM] : NAV_ITEMS }, { label: 'Help', items: [{ ...SUPPORT_ITEM, badge: supportUnread, badgeTitle: `${supportUnread} new repl${supportUnread === 1 ? 'y' : 'ies'} from RealtyVA` }, GUIDE_ITEM] }]}
      activeId={view}
      onNavigate={(id) => id !== view && navigate(`/${id}`)}
    >
      {view === 'assistant' && <AssistantHome />}
      {view === 'dashboard' && <AgentDashboard />}
      {view === 'leads' && <AgentLeads />}
      {view === 'conversations' && <AgentConversations />}
      {view === 'appointments' && <AgentAppointments />}
      {view === 'availability' && <AgentAvailability />}
      {view === 'support' && <SupportView />}
      {view === 'ai-usage' && <AiUsageView />}
    </AppShell>
  );
};
