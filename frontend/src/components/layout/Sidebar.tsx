import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  MessageSquare,
  PhoneCall,
  CalendarCheck,
  Repeat,
  UserCheck,
  Plug,
  Bot,
  Clock,
  ShieldCheck,
  Settings,
  ClipboardCheck,
  Copy,
  // CreditCard, (used by Plans & Billing, hidden for now)
  Sparkles,
  LifeBuoy,
} from 'lucide-react';
import { useAssistant } from '../assistant/AssistantProvider';
import type { AppView } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { canOpenView } from '../../lib/access';
import { LEADS_CHANGED_EVENT, leadsApi } from '../../api/client';
import { consentReviewCount } from '../../utils/consentReviewApi';
import { duplicateCount } from '../../utils/duplicatesApi';
import { useSupportUnread } from '../../utils/useSupportUnread';
import { importReviewEnabled } from '../../utils/fileImportApi';
import type { NavGroup, NavItem } from './DashboardSidebar';

type OwnerNavItem = NavItem & { id: AppView };

/**
 * The owner app's navigation, ordered by how often each page is opened: the
 * overview, then the daily lead work, then scheduling, then the team, and the
 * one-time setup last with Settings at the very bottom. Within a group the
 * most-used page leads. Short labels — the page itself carries the full
 * title. DashboardSidebar renders it.
 *
 * Each page is listed only for someone holding the permission its API needs
 * (lib/access VIEW_PERMISSION), so a custom role sees the pages its
 * permissions open and no page that would answer "no permission".
 */
export function useOwnerNav(): NavGroup[] {
  const { role, agentProfileId, can, permissions } = useAuth();
  const isOwner = role === 'owner';
  const canImport = can('lead.import');
  const [consentOn, setConsentOn] = useState(false);
  const [importsOn, setImportsOn] = useState(false);
  // Import Review is open while file import is switched on (its "Consent needed" tab holds manual leads
  // awaiting consent). With imports off, Consent Review shows while a lead added by hand waits there.
  useEffect(() => {
    if (!isOwner || !canImport) return;
    const check = () =>
      void Promise.all([importReviewEnabled(), consentReviewCount()]).then(([imports, awaiting]) => {
        setImportsOn(imports);
        setConsentOn(awaiting > 0);
      });
    check();
    window.addEventListener(LEADS_CHANGED_EVENT, check);
    return () => window.removeEventListener(LEADS_CHANGED_EVENT, check);
  }, [isOwner, canImport]);

  // The All Leads badge counts only leads still at New, across every lead (not just the page loaded),
  // from the same stats the Leads tabs use. Kept current on every lead change and once a minute.
  const canReadLeads = can('lead.read');
  const [newLeads, setNewLeads] = useState(0);
  useEffect(() => {
    if (!canReadLeads) return;
    const load = () =>
      void leadsApi
        .stats()
        .then((s) => setNewLeads(s.byStatus.new ?? 0))
        .catch(() => undefined);
    load();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 60_000);
    window.addEventListener(LEADS_CHANGED_EVENT, load);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(LEADS_CHANGED_EVENT, load);
    };
  }, [canReadLeads]);

  // Duplicates to review, for the badge; only for someone who sees every lead (merging moves history between them).
  const canMerge = can('lead.read');
  const [duplicates, setDuplicates] = useState(0);
  useEffect(() => {
    if (!canMerge) return;
    const load = () => void duplicateCount().then(setDuplicates);
    load();
    window.addEventListener(LEADS_CHANGED_EVENT, load);
    return () => window.removeEventListener(LEADS_CHANGED_EVENT, load);
  }, [canMerge]);

  const assistantReady = useAssistant().availability === 'ready';
  const supportUnread = useSupportUnread();

  const groups: { label?: string; items: OwnerNavItem[] }[] = [
    {
      label: 'Overview',
      items: [
        // The home page. Listed only while the assistant can be used; its page sends anyone else to the dashboard.
        ...(assistantReady ? [{ id: 'assistant' as const, label: 'Ask RealtyVA', icon: Sparkles, hint: 'Ask questions about your leads, calls and team in plain English' }] : []),
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'Today at a glance: new leads, calls, bookings and conversion' },
      ],
    },
    {
      // The day-to-day work on a lead, in the order it happens: the lead
      // arrives, the AI messages and calls it, then nurtures it.
      label: 'Leads',
      items: [
        { id: 'leads', label: 'All Leads', icon: Users, hint: 'Every lead from every source, with status and next step', badge: newLeads, badgeTitle: `${newLeads} new lead${newLeads === 1 ? '' : 's'}` },
        { id: 'conversations', label: 'Conversations', icon: MessageSquare, hint: 'Every SMS and email thread with your leads' },
        { id: 'calls', label: 'AI Calls', icon: PhoneCall, hint: 'Calls the AI agent made, with recordings, transcripts and outcomes' },
        { id: 'followups', label: 'Follow-ups', icon: Repeat, hint: 'Scheduled nurture messages and calls for leads not ready yet' },
        ...(importsOn
          ? [{ id: 'import_review' as const, label: 'Import Review', icon: ClipboardCheck, hint: 'Imported leads, and leads added by hand, to approve before the AI contacts them' }]
          : consentOn
            ? [{ id: 'consent_review' as const, label: 'Consent Review', icon: ClipboardCheck, hint: 'Leads added by hand that need consent before the AI contacts them' }]
            : []),
        ...(canMerge
          ? [{ id: 'duplicates' as const, label: 'Duplicates', icon: Copy, hint: 'Possible duplicate leads to review and merge', badgeTone: 'warning' as const, badge: duplicates, badgeTitle: `${duplicates} possible duplicate${duplicates === 1 ? '' : 's'} to review` }]
          : []),
      ],
    },
    {
      // Booked appointments plus everything read from the calendar connected
      // once under Settings → Calendar, where its meetings are listed too.
      // Its members are added from Team Members.
      label: 'Scheduling',
      items: [
        { id: 'appointments', label: 'Appointments', icon: CalendarCheck, hint: 'Meetings booked with leads, by you or the AI agent' },
        // Only for an owner who takes leads: an agent profile is what the screen
        // reads and writes, and an owner without one has no hours to set.
        ...(isOwner && agentProfileId
          ? [{ id: 'my_availability' as const, label: 'My Availability', icon: Clock, hint: 'The hours leads can book you' }]
          : []),
      ],
    },
    {
      label: 'Team',
      items: [
        // Every user in the organization (owners, agents, custom roles), not
        // only agents — hence "Team Members". The view id stays `agents` so
        // existing /agents links keep working.
        { id: 'agents', label: 'Team Members', icon: UserCheck, hint: 'Owners, agents and their lead assignments' },
        { id: 'roles', label: 'Roles & Permissions', icon: ShieldCheck, hint: 'Who can see and do what' },
      ],
    },
    {
      label: 'Lead Sources',
      items: [{ id: 'integrations', label: 'Integrations', icon: Plug, hint: 'Connect lead sources, CRMs and calendars' }],
    },
    {
      label: 'Setup',
      items: [
        // "AI Call Agent" is the AI that calls and texts leads. The label changed so it is not mixed up with
        // Ask RealtyVA, the assistant for staff; the view id stays so /ai-settings links keep working.
        { id: 'ai_settings', label: 'AI Call Agent', icon: Bot, hint: 'Voice, script and rules for the AI that calls and texts leads' },
        // Plans & Billing is hidden for now; it comes back later. Uncomment to show it again.
        // { id: 'pricing', label: 'Plans & Billing', icon: CreditCard, hint: 'Your plan, usage and invoices' },
        { id: 'settings', label: 'Settings', icon: Settings, hint: 'Organization, calendar, phone numbers and appearance' },
      ],
    },
    {
      label: 'Help',
      items: [{ id: 'support', label: 'Help & Support', icon: LifeBuoy, hint: 'Ask the RealtyVA team for help and follow your requests', badge: supportUnread, badgeTitle: `${supportUnread} new repl${supportUnread === 1 ? 'y' : 'ies'} from RealtyVA` }],
    },
  ];

  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => canOpenView(item.id, permissions)) }))
    .filter((group) => group.items.length > 0);
}
