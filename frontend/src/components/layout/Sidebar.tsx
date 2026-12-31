import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Gauge,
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
  Rocket,
  CreditCard,
  Sparkles,
  LifeBuoy,
  BookOpen,
} from 'lucide-react';
import { useAssistant } from '../assistant/AssistantProvider';
import type { AppView } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { canOpenView } from '../../lib/access';
import { LEADS_CHANGED_EVENT, leadsApi, upNextCount } from '../../api/client';
import { consentReviewCount } from '../../utils/consentReviewApi';
import { duplicateCount } from '../../utils/duplicatesApi';
import { useSupportUnread } from '../../utils/useSupportUnread';
import { importReviewEnabled, reviewQueue } from '../../utils/fileImportApi';
import { outreachSchedulingEnabled } from '../../utils/outreachApi';
import type { NavGroup, NavItem } from './DashboardSidebar';

/** A view in the app, or (with href) a page outside it such as the product guide. */
/** The product guide (/guide), opened in a new tab. Shared with the agent sidebar. */
export const GUIDE_ITEM: NavItem & { href: string } = { id: 'guide', label: 'Guide', icon: BookOpen, href: '/guide', hint: 'How to set up and use RealtyVA, step by step (opens in a new tab)' };

type OwnerNavItem = (NavItem & { id: AppView }) | (NavItem & { href: string });

/**
 * The app's navigation, the same for everyone and built from what they hold: each page is listed only
 * for someone holding the permission its API needs (lib/access VIEW_PERMISSION). Leads, Chat History,
 * Call History, Appointments and the Dashboard show an agent their own leads and an owner the whole
 * office: one page each, no copies. Give an agent a role with Integrations and Integrations joins
 * their sidebar. Ordered by how often each page is opened: the
 * overview, then the daily lead work, then scheduling, then the team, and the
 * one-time setup last with Settings at the very bottom. Within a group the
 * most-used page leads. Short labels — the page itself carries the full
 * title. DashboardSidebar renders it.
 *
 * Each page is listed only for someone holding the permission its API needs
 * (lib/access VIEW_PERMISSION), so a custom role sees the pages its
 * permissions open and no page that would answer "no permission".
 */
export function useAppNav(): NavGroup[] {
  const { can, access } = useAuth();
  const canImport = can('import.view');
  const [consentOn, setConsentOn] = useState(false);
  const [importsOn, setImportsOn] = useState(false);
  // What waits there, for the badge: leads awaiting consent, plus uploaded rows waiting for review.
  const [toReview, setToReview] = useState(0);
  // Import Review is open while file import is switched on (its "Consent needed" tab holds manual leads
  // awaiting consent). With imports off, Consent Review shows while a lead added by hand waits there.
  useEffect(() => {
    if (!canImport) return;
    const check = () =>
      void Promise.all([importReviewEnabled(), consentReviewCount()]).then(async ([imports, awaiting]) => {
        const waitingRows = imports ? await reviewQueue({ state: 'pending', limit: 1 }).then((p) => p.total ?? 0, () => 0) : 0;
        setImportsOn(imports);
        setConsentOn(awaiting > 0);
        setToReview(awaiting + waitingRows);
      });
    check();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') check();
    }, 60_000);
    window.addEventListener(LEADS_CHANGED_EVENT, check);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(LEADS_CHANGED_EVENT, check);
    };
  }, [canImport]);

  // Outreach lists bulk launches, which exist only while the server has Start now / Schedule on.
  const [outreachOn, setOutreachOn] = useState(false);
  useEffect(() => {
    if (!canImport) return;
    void outreachSchedulingEnabled()
      .then(setOutreachOn)
      .catch(() => undefined);
  }, [canImport]);

  // The Leads badge counts only leads still at New, across every lead they see (not just the page loaded),
  // from the same stats the Leads tabs use: new leads the AI contacts next, so saved-only leads (often a whole file) and
  // leads in Needs review (they have their own count) do not light it up. Kept current on every lead change and once a minute.
  const canReadLeads = can('lead.view');
  const [newLeads, setNewLeads] = useState(0);
  useEffect(() => {
    if (!canReadLeads) return;
    const load = () =>
      void leadsApi
        .stats()
        .then((s) => setNewLeads(upNextCount(s)))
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
  const canMerge = can('duplicate.view');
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
      label: 'Home',
      items: [
        // The home page. Listed only while the assistant can be used; its page sends anyone else to the dashboard.
        ...(assistantReady ? [{ id: 'assistant' as const, label: 'Ask RealtyVA', icon: Sparkles, hint: 'Ask questions about your leads, calls and team in plain English' }] : []),
        { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'Today at a glance: new leads, calls, bookings and conversion' },
      ],
    },
    {
      // Setting up the AI and where leads come from, right after Home.
      label: 'Build',
      items: [
        // The AI that calls and texts leads (formerly "AI Call Agent"); the view id stays so /ai-settings links keep working.
        { id: 'ai_settings', label: 'Call Assistant', icon: Bot, hint: 'Voice, script and rules for the AI that calls and texts leads' },
        { id: 'integrations', label: 'Integrations', icon: Plug, hint: 'Connect lead sources, CRMs and calendars' },
      ],
    },
    {
      // The day-to-day work on a lead, in the order it happens: the lead
      // arrives, the AI messages and calls it, then nurtures it.
      label: 'Leads',
      items: [
        { id: 'leads', label: 'Leads', icon: Users, hint: 'Your leads (or every lead, with Whole office), with status and next step', badge: newLeads, badgeTitle: `${newLeads} new lead${newLeads === 1 ? '' : 's'}` },
        ...(outreachOn
          ? [{ id: 'outreach' as const, label: 'Outreach', icon: Rocket, hint: 'Every batch you started or scheduled: who talked, who did not pick up, which calls failed, who is waiting' }]
          : []),
        { id: 'followups', label: 'Follow-ups', icon: Repeat, hint: 'Scheduled nurture messages and calls for leads not ready yet' },
        ...(importsOn
          ? [{ id: 'import_review' as const, label: 'Import Review', icon: ClipboardCheck, hint: 'Leads from uploaded files, and leads added by hand, to approve before the AI contacts them', badgeTone: 'warning' as const, badge: toReview, badgeTitle: `${toReview} lead${toReview === 1 ? '' : 's'} waiting for review or consent` }]
          : consentOn
            ? [{ id: 'consent_review' as const, label: 'Consent Review', icon: ClipboardCheck, hint: 'Leads added by hand that need consent before the AI contacts them', badgeTone: 'warning' as const, badge: toReview, badgeTitle: `${toReview} lead${toReview === 1 ? '' : 's'} waiting for consent` }]
            : []),
        ...(canMerge
          ? [{ id: 'duplicates' as const, label: 'Duplicates', icon: Copy, hint: 'Possible duplicate leads to review and merge', badgeTone: 'warning' as const, badge: duplicates, badgeTitle: `${duplicates} possible duplicate${duplicates === 1 ? '' : 's'} to review` }]
          : []),
      ],
    },
    {
      // The record of every call and message with leads.
      label: 'Data',
      items: [
        { id: 'calls', label: 'Call History', icon: PhoneCall, hint: 'Calls the AI agent made, with recordings, transcripts and outcomes' },
        { id: 'conversations', label: 'Chat History', icon: MessageSquare, hint: 'Every SMS and email thread with your leads' },
        { id: 'ai_usage', label: 'AI Usage', icon: Gauge, hint: 'Requests and tokens used by Ask RealtyVA' },
      ],
    },
    {
      // Booked appointments plus everything read from the calendar connected
      // once under Settings → Calendar, where its meetings are listed too.
      // Its members are added from Team Members.
      label: 'Scheduling',
      items: [
        { id: 'appointments', label: 'Appointments', icon: CalendarCheck, hint: 'Meetings booked with leads, by you or the AI agent' },
        { id: 'my_availability', label: 'Availability', icon: Clock, hint: 'Your working hours for live call transfers' },
      ],
    },
    {
      // How the office itself is set up: its settings, its people and what each role may do.
      label: 'System',
      items: [
        // The free trial (GET /access) and Contact us; no Stripe until subscriptions open.
        { id: 'pricing', label: 'Plans & Billing', icon: CreditCard, hint: 'Your free trial, and how to reach us for more' },
        { id: 'settings', label: 'Settings', icon: Settings, hint: 'Organization, calendar and appearance' },
        // Every user in the organization (owners, agents, custom roles), not only agents. The view id
        // stays `agents` so existing /agents links keep working.
        { id: 'agents', label: 'Team', icon: UserCheck, hint: 'Owners, agents and their lead assignments' },
        { id: 'roles', label: 'Roles & Permissions', icon: ShieldCheck, hint: 'Who can see and do what' },
      ],
    },
    {
      label: 'Help',
      items: [
        { id: 'support', label: 'Help & Support', icon: LifeBuoy, hint: 'Ask the RealtyVA team for help and follow your requests', badge: supportUnread, badgeTitle: `${supportUnread} new repl${supportUnread === 1 ? 'y' : 'ies'} from RealtyVA` },
        GUIDE_ITEM,
      ],
    },
  ];

  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => !!item.href || canOpenView(item.id as AppView, access)) }))
    .filter((group) => group.items.length > 0);
}
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     