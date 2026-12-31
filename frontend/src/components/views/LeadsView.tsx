import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Ban,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  ClipboardList,
  Contact,
  FileSpreadsheet,
  FileUp,
  Hourglass,
  Mail,
  Pause,
  PenLine,
  PhoneCall,
  PhoneOff,
  Radio,
  Rocket,
  Search,
  ShieldAlert,
  Users,
  Webhook,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useApp } from '../../context/AppContext';
import { LEADS_CHANGED_EVENT, leadsApi, type LeadStats, type ListLeadsParams, type LiveLead, type StartSelection } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { useLiveEvents } from '../../lib/liveEvents';
import { fileImportEnabled } from '../../utils/fileImportApi';
import { getOutreachConfig, startLabel, type OutreachChoice, type OutreachConfig } from '../../utils/outreachApi';
import { ApproveOutreachModal } from '../imports/ApproveOutreachModal';
import { StartOutreachModal, startedMessage } from '../leads/StartOutreachModal';
import { withProgressLink } from '../outreach/progressLink';
import { useNavigate } from 'react-router-dom';
import { errorText } from '../common/SheetModal';
import { FileImportModal } from '../imports/FileImportModal';
import { NewLeadModal } from '../modals/NewLeadModal';
import { PAGE_SIZE_OPTIONS, Pagination } from '../common/Pagination';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { Lead, LeadTemperature } from '../../types';
import { followUpReasonLabel, normalizeStatus, statusDot, statusLabel, statusTone } from '../../lib/leadStatus';
import { formatDateTime } from '../../lib/datetime';
import { Button, IconButton } from '../common/Button';
import { Select } from '../common/Select';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { SendLineNote, SendLineNoteIfBlocked, useNoSendLine } from '../common/SendLineNote';
import { rejoinLine, rejoinsOnApprove, reviewApprovalsMessage } from '../../utils/leadReview';

/**
 * Lead pipeline — live rows only.
 *
 * The demo pipeline that used to render here came from AppContext's localStorage
 * store, and a second "Live Leads" panel sat above it. Both are gone: this table
 * shows exactly what the backend holds. A row carries only what the pipeline is
 * worked by — who, the number to call, how hot, their budget, where they came from,
 * who holds them, where they stand — and the dossier has the rest (email, location,
 * timeline, the form's answers).
 * A fact with nothing behind it yet renders a muted dash instead of being dropped.
 *
 * Rows are mapped to `Lead` for the shared detail / pre-call modals and
 * registered with AppContext, but rendering reads the raw `LiveLead` so a null
 * stays distinguishable from a zero.
 */

const DASH = '—';

/** Canonical values arrive underscored (`under_30_days`); the table reads better without them. */
const humanize = (v: string | null | undefined) => (v ? v.replace(/_/g, ' ') : null);

const fullName = (l: LiveLead) =>
  [l.firstName, l.lastName].filter(Boolean).join(' ') || 'Unnamed lead';

const thousands = (n: number) => `$${(n / 1000).toFixed(0)}k`;

/** "$250k – $400k", "$250k+", "up to $400k"; null when the lead gave no budget. */
const budgetRange = (l: LiveLead): string | null => {
  const { minBudget: lo, maxBudget: hi } = l;
  if (lo !== null && hi !== null) return lo === hi ? thousands(lo) : `${thousands(lo)} – ${thousands(hi)}`;
  if (lo !== null) return `${thousands(lo)}+`;
  if (hi !== null) return `up to ${thousands(hi)}`;
  return null;
};

/** A webhook and nothing more: there is no product to name, so "webhook" IS the answer. */
const GENERIC_WEBHOOK_PROVIDERS = new Set(['WEBHOOK', 'CUSTOM']);

/**
 * What the row is badged with: where the lead actually came from.
 *
 * This column answers "which form did this person fill in", so it is keyed off
 * the PROVIDER, never off `connectionMethod`. Connection method is how we were
 * wired up — reading it here badged every `MANUAL` source "webhook", so a Google Form (connected
 * through Google, but delivering via a script the owner installs rather than a
 * webhook we create over Google's API) read exactly like a pasted URL.
 *
 * The customer's own label for the form ("Buyer Inquiry") stays on hover.
 */
const sourceLabel = (l: LiveLead): string => {
  const s = l.source;
  if (!s) return 'manual';
  const provider = (s.provider ?? '').toUpperCase();
  if (!provider || GENERIC_WEBHOOK_PROVIDERS.has(provider)) return 'webhook';
  return provider.toLowerCase().replace(/_/g, ' ');
};

/**
 * The channel as a glyph, so a column of sources is told apart at a glance
 * without a colour per source: colour in this table already means urgency
 * (temperature) and lifecycle (status), and a third rainbow would drown both.
 */
const sourceIcon = (l: LiveLead): LucideIcon => {
  const s = l.source;
  // Only a lead typed in has no source: the pen.
  if (!s) return PenLine;
  // A form keeps its own glyph whatever the transport — the same one the Google
  // Forms card uses — because the reader is looking for the form, not the wiring.
  if ((s.provider ?? '').toUpperCase() === 'GOOGLE_FORMS') return ClipboardList;
  if ((s.provider ?? '').toUpperCase() === 'GMAIL') return Mail;
  switch ((s.connectionMethod ?? '').toUpperCase()) {
    case 'API':
      return Radio;
    case 'SYNC':
      // A connected CRM syncs too; only a spreadsheet gets the sheet glyph.
      return ['HUBSPOT', 'BOLDTRAIL'].includes((s.provider ?? '').toUpperCase()) ? Contact : FileSpreadsheet;
    case 'UPLOAD':
      return FileUp;
    default:
      return Webhook;
  }
};

/**
 * Why a row deserves a second look, as one icon's tooltip: an answer we could
 * not store, a contact shared with other leads, a phone or email we cannot use.
 * The row only says "look"; the dossier has the detail.
 */
const attentionReasons = (l: LiveLead): string[] => [
  ...(l.needsReview ? l.reviewReasons : []),
  // Only while the Duplicates screen still asks about this lead: a pair answered "Not the same
  // person" (a couple on one phone) stops warning. Said once, when the lead carries no
  // "Possible duplicate" warning of its own.
  ...(l.openDuplicates > 0 && !(l.needsReview && l.reviewReasons.some((r) => r.startsWith('Possible duplicate')))
    ? [`May be the same person as ${l.openDuplicates === 1 ? 'another lead' : `${l.openDuplicates} other leads`} — review it under Leads → Duplicates.`]
    : []),
  // Such a lead must never be auto-dialed. Only said here when the lead carries no warning of
  // its own about the number — otherwise this is the same news twice.
  ...(l.phone && !l.phoneValid && !(l.needsReview && l.reviewReasons.some((r) => r.startsWith('Phone')))
    ? ['Phone cannot be dialed (no country code) — add the code where this lead came from: in the file or sheet, then upload or sync again; or edit the lead']
    : []),
  // Nothing to call or text: no number at all (an unparseable one is reported just above).
  ...(l.timezone && !l.timezone.hasPhone && !l.phone ? ['No phone number — this lead cannot be called or texted.'] : []),
  // No clock to measure calling hours against: held until an agent sets the zone in the lead's details.
  ...(l.timezone && l.timezone.hasPhone && (l.timezone.status === 'needs_review' || l.timezone.status === 'unknown')
    ? [`Time zone ${l.timezone.status === 'needs_review' ? 'needs review' : 'unknown'} (${l.timezone.reason}) — not called or texted until an agent sets it in the lead's details.`]
    : []),
  // Stored, but never used to match this lead to another — see the email_valid guard in createLead.
  ...(l.email && !l.emailValid ? ['Not a usable email address — excluded from matching and email outreach.'] : []),
];

const temperatureTone = (t: string | null) => {
  switch (t) {
    case 'hot':
      return 'bg-rose-500/20 text-rose-300 border border-rose-500/40';
    case 'warm':
      return 'bg-amber-500/20 text-amber-300 border border-amber-500/40';
    case 'cold':
      return 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30';
    default:
      return 'bg-slate-800 text-slate-400 border border-slate-700';
  }
};

/**
 * LiveLead -> Lead, for the lead detail modal only.
 *
 * Every gap becomes the zero value the `Lead` type demands, which is why the
 * table never renders from this shape: `budgetMin: 0` cannot be told apart from
 * a lead that genuinely has no budget yet.
 */
export const toLead = (l: LiveLead): Lead => ({
  id: l.id,
  organizationId: 'live',
  assignedAgentId: l.assignedAgent?.id ?? '',
  assignedAgentName: l.assignedAgent?.name,
  firstName: l.firstName ?? '',
  lastName: l.lastName ?? '',
  email: l.email ?? '',
  phone: l.phone ?? '',
  // Same label as the table badge. `LeadSource` is the demo store's closed
  // union, so an unrecognised provider would widen it — acceptable because
  // nothing branches on this value; it is displayed and nothing more.
  source: sourceLabel(l) as Lead['source'],
  sourceId: l.source?.id,
  status: normalizeStatus(l.status),
  followUpReason: l.followUpReason,
  leadType: 'buyer',
  preferredLocation: l.location ?? '',
  budgetMin: l.minBudget ?? 0,
  budgetMax: l.maxBudget ?? 0,
  propertyType: '',
  bedrooms: l.bedrooms ?? 0,
  timeline: humanize(l.timeline) ?? '',
  financingStatus: humanize(l.financingStatus) ?? '',
  preapprovalStatus: l.financingStatus === 'pre_approved',
  score: l.score,
  temperature: (l.temperature as LeadTemperature) ?? 'cold',
  consentStatus: l.consentStatus as Lead['consentStatus'],
  dncStatus: l.dncStatus,
  createdAt: l.createdAt,
  updatedAt: l.updatedAt,
  notes: humanize(l.motivation) ?? undefined,
  customFields: l.customFields,
  timezone: l.timezone,
  needsReview: l.needsReview,
  reviewReasons: l.reviewReasons,
});

const SKIP_TEXT: Record<string, string> = {
  DO_NOT_CONTACT: 'opted out',
  STATUS_CHANGED: 'already being worked',
  NO_DIALABLE_PHONE: 'no dialable phone',
  ALREADY_RELEASED: 'already in outreach',
  AGENT_TAKEOVER: 'an agent is texting them',
};

/**
 * The line under a lead's status that says where it stands with outreach, or null. noLine: nothing can be
 * called or texted yet (no phone number, a refused key, on hold), so a lead about to be contacted says what
 * it really waits for instead of "starting".
 */
function outreachLine(o: LiveLead['outreach'], noLine = false): { Icon: LucideIcon; text: string; title: string; tone: string } | null {
  if (!o) return null;
  if (noLine && (o.state === 'released' || o.state === 'up_next' || o.state === 'waiting'))
    return {
      Icon: PhoneOff,
      text: 'Waiting for a phone number',
      title: 'Nothing can be called or texted until a phone number is connected in Call Assistant; then this lead is contacted on its own',
      tone: 'text-amber-300',
    };
  switch (o.state) {
    case 'scheduled':
      return { Icon: CalendarClock, text: `Scheduled · ${startLabel(o.startAt, o.timeZone)}`, title: 'Approved in a scheduled outreach batch: released at this time', tone: 'text-sky-300' };
    case 'waiting':
      return { Icon: Hourglass, text: 'Waiting for a call slot', title: 'Its batch has started; it is released when a call slot is free and the contact window is open', tone: 'text-amber-300' };
    case 'released':
      return { Icon: Rocket, text: 'Released · strategy starting', title: 'Released by its batch: the outreach strategy picks it up within seconds', tone: 'text-emerald-300' };
    case 'skipped':
      return { Icon: Ban, text: `Skipped · ${SKIP_TEXT[o.reason ?? ''] ?? 'not contacted'}`, title: 'Approved in a batch but not contacted', tone: 'text-slate-400' };
    case 'paused':
      return { Icon: Pause, text: 'Outreach paused', title: 'Nothing automated contacts this lead until it is released', tone: 'text-slate-400' };
    case 'not_called':
      return {
        Icon: Archive,
        text: 'Saved only',
        title: 'No outreach: nobody calls or texts this lead until someone starts it (Leads → Saved only)',
        tone: 'text-slate-300',
      };
    case 'up_next':
      return {
        Icon: Clock,
        text: 'Waiting for first contact',
        title: 'Outreach is on: the AI contacts this lead inside their calling hours, when a line is free',
        tone: 'text-emerald-300',
      };
  }
}

// Kept short on purpose: appointments have their own page in the sidebar, and a new lead is either being
// contacted (All Leads shows it) or saved (Saved only).
type Tab = 'all' | 'review' | 'saved' | LeadTemperature;
const TABS: readonly Tab[] = ['all', 'review', 'saved', 'hot', 'warm', 'cold'];
/** ?tab=… from a link; an unknown one (an old bookmark) opens All Leads. */
const tabFrom = (search: string): Tab | null => {
  const t = new URLSearchParams(search).get('tab');
  return t && (TABS as readonly string[]).includes(t) ? (t as Tab) : null;
};

/** Poll cadence while the live stream is connected. Module-level, so it is one stable object. */
const STREAM_UP_CADENCE = { baseIntervalMs: 60_000, maxIntervalMs: 60_000 } as const;

const PAGE_SIZE_KEY = 'ep_leads_page_size';
const SEARCH_DEBOUNCE_MS = 300;

/** The value, `delay` ms after it last changed — so search does not fire per keystroke. */
function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** The remembered rows-per-page, or the smallest size. */
function readPageSize(): number {
  try {
    const stored = Number(localStorage.getItem(PAGE_SIZE_KEY));
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(stored) ? stored : PAGE_SIZE_OPTIONS[0];
  } catch {
    return PAGE_SIZE_OPTIONS[0];
  }
}

/** What a tab asks the server for. */
const TAB_FILTER: Record<Tab, Pick<ListLeadsParams, 'temperature' | 'needsReview' | 'notCalled'>> = {
  all: {},
  // Waiting for a person: imported from a connected app (Google Sheets, HubSpot…), or flagged on arrival.
  review: { needsReview: true },
  // Saved only (or a cancelled schedule): in Leads, never contacted, waiting for someone to start them.
  saved: { notCalled: 'true' },
  hot: { temperature: 'hot' },
  warm: { temperature: 'warm' },
  cold: { temperature: 'cold' },
};

export const LeadsView: React.FC = () => {
  // Set when the reader takes leads: their own entry in the agent filter reads "Mine".
  const { user, can } = useAuth();
  // The permission the server checks on adding leads, not the Owner role: a custom role can reach this screen too.
  // Add Leads: a lead by hand with lead.create, a file with import.upload (while file import is on).
  // Without lead.view_all the server sends only the leads assigned to them: no agent filter then.
  const wholeOffice = can('lead.view_all');
  const canAdd = can('lead.create');
  const canUpload = can('import.upload');
  const navigate = useNavigate();
  // Nothing can be called or texted yet: said once at the top, and on each lead that would otherwise say "starting".
  const noLine = useNoSendLine(can('followup.view'));
  // A bulk start or approval with a time picked is a launch: its toast links to the Outreach page.
  const toOutreach = can('import.view') ? () => navigate('/outreach') : null;
  // "Add Leads": one lead typed in by hand, or a file import where the server has it switched on.
  const [canImport, setCanImport] = useState(false);
  const [addMenu, setAddMenu] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  useEffect(() => {
    if (canUpload) void fileImportEnabled().then(setCanImport);
  }, [canUpload]);
  const {
    setSelectedLeadId,
    registerExternalLeads,
  } = useApp();

  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounced(searchQuery, SEARCH_DEBOUNCE_MS);
  // ?tab=hot etc. lets other screens (the dashboard) open Leads pre-filtered.
  const { search } = useLocation();
  const [selectedTab, setSelectedTab] = useState<Tab>(() => tabFrom(search) ?? 'all');
  // A link to another tab while already here (an import's "See them in Saved only") moves the tab too.
  useEffect(() => {
    const t = tabFrom(search);
    if (t) setSelectedTab(t);
  }, [search]);
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  // ?agent=unassigned (the dashboard's "Hot leads with no agent") opens the list on leads nobody holds.
  // Only for someone who has the agent filter on screen: without it they could not clear it again.
  const unassignedLink = wholeOffice && new URLSearchParams(search).get('agent') === 'unassigned';
  const [agentFilter, setAgentFilter] = useState<string>(unassignedLink ? 'unassigned' : 'all');
  useEffect(() => {
    if (unassignedLink) setAgentFilter('unassigned');
  }, [unassignedLink, search]);
  // Search, filters and paging all happen server-side; any change of filter starts over at the first page.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(readPageSize);
  // Reset during render, not in an effect: an effect runs after the new filter
  // has already been fetched with the old page number, so page 2 of a one-page
  // filter came back empty ("No leads match" beside "Hot (24)").
  const filterKey = JSON.stringify([debouncedSearch, selectedTab, sourceFilter, agentFilter, pageSize]);
  const [pageFilterKey, setPageFilterKey] = useState(filterKey);
  /** Needs review: the leads ticked for "Approve", and whether the confirm popup is open. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** Saved only: every lead in the list is selected, past this page ("Select all N"), sent as the list's filters. */
  const [allMatching, setAllMatching] = useState(false);
  const [starting, setStarting] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  /** When to call the approved leads (outreach scheduling): null when the server has it off, undefined until read. */
  const [outreachConfig, setOutreachConfig] = useState<OutreachConfig | null | undefined>(undefined);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  if (pageFilterKey !== filterKey) {
    setPageFilterKey(filterKey);
    setPage(1);
    setPicked(new Set());
    setAllMatching(false);
  }

  const params = useMemo<ListLeadsParams>(
    () => ({
      page,
      limit: pageSize,
      search: debouncedSearch,
      ...TAB_FILTER[selectedTab],
      sourceId: sourceFilter === 'all' ? undefined : sourceFilter,
      agentId: agentFilter === 'all' || agentFilter === 'unassigned' ? undefined : agentFilter,
      unassigned: agentFilter === 'unassigned',
    }),
    [page, pageSize, debouncedSearch, selectedTab, sourceFilter, agentFilter],
  );

  // One fetch, both payloads. They are always read together, so a failure in
  // either has to be a failure of the pair — a lead list rendered beside counts
  // from a minute ago is worse than a moment of staleness in both.
  const load = useCallback(async () => {
    const [leads, stats] = await Promise.all([leadsApi.list(params), leadsApi.stats()]);
    return { leads, stats };
  }, [params]);

  // The push path. The backend knows the moment a submission becomes a lead, so
  // this screen is told rather than asked to guess. Subscribed before the query
  // because the query's cadence depends on whether the stream is up. The handler
  // only runs after render, by when `invalidate` below exists, and useLiveEvents
  // reads it through a ref, so an inline handler costs no reconnect.
  const { connected } = useLiveEvents((e) => {
    if (e.type === 'lead.created' || e.type === 'lead.assigned' || e.type === 'lead.updated') invalidate();
  });

  // Stream up: it reports every change as it happens, so the poll is only a
  // safety net — once a minute, and an event or a return to the tab refetches
  // without dropping back to 5-second polling. Stream down: the default
  // 5-second poll backing off to a minute, the reliability fallback as before.
  // A new page or filter is a different question, so its key discards the old rows and asks at once.
  const { data, error, refreshing, stale, refresh, invalidate } = useLiveQuery(load, {
    ...(connected ? STREAM_UP_CADENCE : {}),
    refreshKey: JSON.stringify(params),
  });

  // This tab's own assignments refetch at once, stream or no stream.
  useEffect(() => {
    const onChanged = (): void => invalidate();
    window.addEventListener(LEADS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(LEADS_CHANGED_EVENT, onChanged);
  }, [invalidate]);

  const rows = data?.leads.data ?? [];
  const meta = data?.leads.meta ?? null;
  const stats: LeadStats | null = data?.stats ?? null;

  // The last row of the last page went away (reassigned, filtered out): step back to a page that has rows.
  useEffect(() => {
    if (meta && meta.count === 0 && meta.page > 1 && meta.total > 0) setPage(meta.totalPages);
  }, [meta]);

  const changePageSize = (size: number): void => {
    setPageSize(size);
    try {
      localStorage.setItem(PAGE_SIZE_KEY, String(size));
    } catch {
      /* the choice just will not be remembered */
    }
  };

  const mapped = useMemo(() => {
    const byId: Record<string, Lead> = {};
    for (const l of rows) byId[l.id] = toLead(l);
    return byId;
  }, [rows]);

  // Register with the context so the detail and pre-call modals — which look a
  // lead up by id — can resolve a row that is not in the demo store.
  useEffect(() => {
    registerExternalLeads(Object.values(mapped));
  }, [mapped, registerExternalLeads]);

  // Source options come from what has actually arrived rather than a hardcoded
  // list: a source exists here only once it holds a lead. The server lists them
  // across every page, not just the one on screen.
  //
  // Two sources can carry the same name — only the code is unique — and a column of
  // identical entries is a filter nobody can use. Where a name repeats, and only there,
  // its code is shown beside it.
  const sourceOptions = useMemo(() => {
    const all = stats?.sources ?? [];
    const seen = new Map<string, number>();
    for (const s of all) seen.set(s.name, (seen.get(s.name) ?? 0) + 1);
    return all.map((s) => ({ id: s.id, name: (seen.get(s.name) ?? 0) > 1 ? `${s.name} (${s.code})` : s.name }));
  }, [stats]);

  // Agent options from real assignments, like the source options above: an
  // agent appears once they hold a lead. The reader's own entry, when they take
  // leads, is first and reads "Mine" — matched on the signed-in user id, which is what
  // an assignment actually holds (`leads.assigned_to_id`), not an agent profile.
  const agentOptions = useMemo(
    () =>
      (stats?.agents ?? [])
        .map((a) => ({ id: a.id, name: a.id === user?.id ? 'Mine' : a.name }))
        .sort((a, b) => Number(b.id === user?.id) - Number(a.id === user?.id) || a.name.localeCompare(b.name)),
    [stats, user?.id],
  );

  // Tab counts cover every lead, not the page on screen; hidden until the first answer arrives.
  const tabCount = (n: number | undefined): string => (stats ? ` (${n ?? 0})` : '');

  // Needs review: ticking and approving many at once. Approving is what the lead's own page does.
  const reviewing = selectedTab === 'review';
  const canApprove = reviewing && can('import.approve');
  // Saved only: ticking and starting many at once (now or scheduled), the same right as a lead's own Start.
  const savedTab = selectedTab === 'saved';
  const canStart = savedTab && can('lead.outreach');
  const selecting = canApprove || canStart;
  const togglePicked = (id: string) => {
    // Unticking one row out of "all N" turns it into the rows on screen, less that one.
    if (allMatching) {
      setAllMatching(false);
      setPicked(new Set(rows.map((l) => l.id).filter((x) => x !== id)));
      return;
    }
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allPicked = rows.length > 0 && (allMatching || rows.every((l) => picked.has(l.id)));
  const matching = meta?.total ?? 0;
  const pickedCount = allMatching ? matching : picked.size;
  const startSelection: StartSelection = allMatching
    ? {
        filter: {
          search: debouncedSearch.trim() || undefined,
          sourceId: sourceFilter === 'all' ? undefined : sourceFilter,
          agentId: agentFilter === 'all' || agentFilter === 'unassigned' ? undefined : agentFilter,
          unassigned: agentFilter === 'unassigned' || undefined,
        },
      }
    : { leadIds: [...picked] };
  const approvePicked = async (choice?: OutreachChoice) => {
    const result = await leadsApi.approveReviews([...picked], choice);
    toast.success(withProgressLink(reviewApprovalsMessage(result), result.outreach && result.released > 0 ? toOutreach : null));
    setPicked(new Set());
    window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
  };
  // Approving many is a bulk launch: read the call limits once, so the dialog can offer Start now / Schedule.
  useEffect(() => {
    if (!canApprove || outreachConfig !== undefined) return;
    getOutreachConfig()
      .then(setOutreachConfig)
      .catch(() => setOutreachConfig(null));
  }, [canApprove, outreachConfig]);
  const approveWithChoice = async (choice: OutreachChoice) => {
    setApproving(true);
    setApproveError(null);
    try {
      await approvePicked(choice);
      setConfirmApprove(false);
    } catch (e) {
      setApproveError(errorText(e));
    } finally {
      setApproving(false);
    }
  };
  // Picked leads whose follow-up sequence was taken away: Approve puts them back in one, it does not call them.
  const rejoining = rows.filter((l) => picked.has(l.id) && rejoinsOnApprove(l.reviewReasons)).length;
  const cols = selecting ? 8 : 7;

  const openLead = (lead: LiveLead) => setSelectedLeadId(lead.id);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      {/* Nothing can be called or texted yet (no phone number, a refused key, on hold): every lead here waits. */}
      {wholeOffice && noLine && <SendLineNote block={noLine} after="Until then nobody here is called or texted." />}

      {/* Top Header & Search Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Leads</h2>
          <p className="text-xs text-slate-400">
            {(() => {
              const total = stats?.total ?? rows.length;
              const noun = total === 1 ? 'lead' : 'leads';
              return wholeOffice ? `${total.toLocaleString()} ${noun} from all your sources` : `${total.toLocaleString()} ${noun} assigned to you`;
            })()}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {(canAdd || canImport) && (
            <div
              className="relative"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAddMenu(false);
              }}
            >
              <Button onClick={() => setAddMenu((v) => !v)} aria-haspopup="menu" aria-expanded={addMenu}>
                Add Leads
              </Button>
              {addMenu && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1 w-56 bg-slate-900 border border-slate-800 rounded-xl shadow-xl p-1 z-20 text-xs"
                >
{canAdd && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddMenu(false);
                      setAddOpen(true);
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <PenLine className="w-3.5 h-3.5 text-emerald-300" />
                    <span>
                      Add a lead
                      <span className="block text-2xs text-slate-500">Type in one person's details</span>
                    </span>
                  </button>
                  )}
                  {canImport && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAddMenu(false);
                        setImportOpen(true);
                      }}
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 text-slate-100 flex items-center gap-2 cursor-pointer"
                    >
                      <FileUp className="w-3.5 h-3.5 text-sky-300" />
                      <span>
                        Import from CSV / Excel
                        <span className="block text-2xs text-slate-500">Reviewed before anyone is contacted</span>
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {addOpen && <NewLeadModal onClose={() => setAddOpen(false)} onCreated={() => refresh()} />}
          {importOpen && (
            <FileImportModal
              onClose={() => setImportOpen(false)}
              onImported={() => {
                // Approved leads appear here; the rest wait in Import Review.
                refresh();
              }}
            />
          )}
        </div>
      </div>

      {/*
        Two different failures, deliberately shown differently.

        `stale` means the table below is real data that simply stopped updating —
        a quiet amber line, because the screen is still usable and shouting about
        it is what made a transient blip read as an outage. The rose block is
        reserved for having nothing to show at all.
      */}
      {stale ? (
        <div className="flex items-center gap-2 text-xs text-amber-300/90 px-1">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Showing the last data we loaded — reconnecting. ({error})
          </span>
        </div>
      ) : error ? (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
          <div className="text-xs text-rose-200 flex-1">
            <div className="font-semibold text-rose-100">Live leads unavailable</div>
            {error}
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={refreshing}
            className="shrink-0 rounded-lg border border-rose-400/40 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/20 disabled:opacity-60"
          >
            {refreshing ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      ) : null}

      {/* Filter Tabs & Search Controls */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-4 shadow-lg">

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
          {[
            { id: 'all', icon: null, label: `All Leads${tabCount(stats?.total)}` },
            // Always there, even at 0: the Sheets notice, Import Review and the help point people to it.
            {
              id: 'review',
              icon: <ShieldAlert className={`w-3.5 h-3.5 ${(stats?.needsReview ?? 0) > 0 ? 'text-amber-400' : 'text-slate-500'}`} />,
              label: `Needs review${tabCount(stats?.needsReview)}`,
            },
            // Always there, even at 0: imports, approvals and connected apps point to it.
            {
              id: 'saved',
              icon: <Archive className={`w-3.5 h-3.5 ${(stats?.notCalled ?? 0) > 0 ? 'text-slate-300' : 'text-slate-500'}`} />,
              label: `Saved only${tabCount(stats?.notCalled)}`,
            },
            { id: 'hot', icon: null, label: `Hot${tabCount(stats?.byTemperature.hot)}` },
            { id: 'warm', icon: null, label: `Warm${tabCount(stats?.byTemperature.warm)}` },
            { id: 'cold', icon: null, label: `Cold${tabCount(stats?.byTemperature.cold)}` },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setSelectedTab(tab.id as Tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                selectedTab === tab.id
                  ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 font-semibold'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Search & Select dropdowns */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">

          <div className={`${wholeOffice ? 'md:col-span-6' : 'md:col-span-9'} relative`}>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name, phone, email, or submarket..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-9 py-2 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1.5 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="md:col-span-3">
            <Select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-300 focus:outline-none focus:border-emerald-500"
            >
              <option value="all">All Lead Sources</option>
              {sourceOptions.map(s => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </div>

          {wholeOffice && (
          <div className="md:col-span-3">
            <Select
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-300 focus:outline-none focus:border-emerald-500"
            >
              {/* The no-filter option, like "All Lead Sources" above. It was called "All Assigned
                  Agents", which reads as "only leads that have an agent" and sent people looking
                  for a bug when unassigned leads showed up too. */}
              <option value="all">All Agents</option>
              <option value="unassigned">Unassigned only</option>
              {agentOptions.map(a => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </div>
          )}

        </div>

      </div>

      {/* Leads Table (PRD Section 37) */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
        {reviewing && (
          <div className="px-4 py-3 border-b border-slate-800 bg-amber-500/5 flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="text-xs text-slate-300 flex-1 leading-relaxed">
              Nobody here is called or texted until you approve them. Some came from a connected app and only wait for your go-ahead;
              others need a fix first, such as a phone number without its country code. The reason is under each name.
            </p>
            {canApprove && (
              <Button
                size="sm"
                icon={<CheckCircle2 />}
                // Waits for the call settings, so the choice of when to call is always offered.
                disabled={picked.size === 0 || outreachConfig === undefined}
                loading={outreachConfig === undefined && picked.size > 0}
                onClick={() => setConfirmApprove(true)}
              >
                {`Approve (${picked.size})`}
              </Button>
            )}
          </div>
        )}
        {savedTab && (
          <div className="px-4 py-3 border-b border-slate-800 bg-slate-500/5 flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="text-xs text-slate-300 flex-1 leading-relaxed">
              Leads you saved without outreach, or whose scheduled start was cancelled. Nobody here is called or texted until you start
              them. Tick the ones to start, then choose Start now or Schedule.
            </p>
            {canStart && (
              <Button size="sm" icon={<PhoneCall />} disabled={pickedCount === 0} onClick={() => setStarting(true)}>
                {`Start outreach (${pickedCount.toLocaleString('en-US')})`}
              </Button>
            )}
          </div>
        )}
        {/* Every row on this page is ticked and the list is longer: offer the whole list, Gmail style. */}
        {canStart && allPicked && matching > rows.length && (
          <div className="px-4 py-2 border-b border-slate-800 bg-slate-950/40 text-2xs text-slate-300 text-center">
            {allMatching ? (
              <>
                All {matching.toLocaleString('en-US')} leads in this list are selected.{' '}
                <Button
                  variant="link"
                  onClick={() => {
                    setAllMatching(false);
                    setPicked(new Set());
                  }}
                >
                  Clear selection
                </Button>
              </>
            ) : (
              <>
                All {rows.length} leads on this page are selected.{' '}
                <Button variant="link" onClick={() => setAllMatching(true)}>
                  Select all {matching.toLocaleString('en-US')} in this list
                </Button>
              </>
            )}
          </div>
        )}
        {/* `relative` makes this scroller the containing block of the sr-only
            "Actions" label (position: absolute); without it the label sat
            against the page and widened it sideways on phones and tablets. */}
        <div className="relative overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-300">
            <thead className="bg-slate-950/60 text-slate-500 uppercase font-semibold text-2xs tracking-wider border-b border-slate-800">
              <tr>
                {selecting && (
                  <th className="pl-4 pr-0 py-2.5 w-8">
                    <input
                      type="checkbox"
                      aria-label="Select every lead on this page"
                      className="accent-emerald-500 cursor-pointer"
                      checked={allPicked}
                      onChange={() => {
                        setAllMatching(false);
                        setPicked(allPicked ? new Set() : new Set(rows.map((l) => l.id)));
                      }}
                    />
                  </th>
                )}
                <th className="px-4 py-2.5">Lead</th>
                <th className="px-4 py-2.5">Temperature</th>
                <th className="px-4 py-2.5">Budget</th>
                <th className="px-4 py-2.5">Source</th>
                <th className="px-4 py-2.5">Assigned agent</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {data === null && error ? (
                // The first load failed: the banner above says why and offers Retry.
                // A pulsing skeleton here would read as "still loading" forever.
                <tr>
                  <td colSpan={cols} className="px-4 py-12 text-center text-slate-500">
                    Leads could not be loaded.
                  </td>
                </tr>
              ) : data === null ? (
                // Skeleton rows in the table's own shape while the first fetch runs.
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} aria-hidden="true" className="animate-pulse">
                    <td className="px-4 py-3.5">
                      <div className="h-3.5 w-32 rounded bg-slate-800" />
                      <div className="h-3 w-44 rounded bg-slate-800/70 mt-2" />
                    </td>
                    {[14, 20, 16, 24, 28, 10].map((w, j) => (
                      <td key={j} className="px-4 py-3.5">
                        <div className="h-3.5 rounded bg-slate-800/80" style={{ width: `${w * 4}px` }} />
                      </td>
                    ))}
                  </tr>
                ))
              ) : rows.length > 0 ? (
                rows.map(lead => {
                  const attention = attentionReasons(lead);
                  const budget = budgetRange(lead);
                  return (
                    <tr
                      key={lead.id}
                      tabIndex={0}
                      className="hover:bg-slate-800/40 transition-colors group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/60"
                      onClick={() => openLead(lead)}
                      onKeyDown={(e) => {
                        // The row itself only: a button inside it already answers its own Enter.
                        if (e.target !== e.currentTarget) return;
                        if (e.key === ' ') e.preventDefault();
                        if (e.key === 'Enter' || e.key === ' ') openLead(lead);
                      }}
                    >
                      {selecting && (
                        <td className="pl-4 pr-0 py-3.5 w-8" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select ${fullName(lead)}`}
                            className="accent-emerald-500 cursor-pointer"
                            checked={allMatching || picked.has(lead.id)}
                            onChange={() => togglePicked(lead.id)}
                          />
                        </td>
                      )}
                      {/* Lead: the name, then the number to call (the email when there is none).
                          Anything worth a second look is one icon with the reasons on hover; the
                          dossier has the rest (email, location, timeline, other answers). */}
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-slate-100 hover:text-emerald-300 transition-colors truncate">
                            {fullName(lead)}
                          </span>
                          {attention.length > 0 && (
                            <span role="img" aria-label={attention.join(' ')} title={attention.join('\n')} className="shrink-0 cursor-help">
                              <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                            </span>
                          )}
                        </div>
                        <div className="text-2xs text-slate-400 mt-0.5 truncate max-w-[220px]">
                          {lead.phone || lead.email || <span className="text-slate-600">{DASH}</span>}
                        </div>
                        {/* Needs review: why, as text, so a phone (no hover) shows it too. */}
                        {reviewing && lead.reviewReasons.length > 0 && (
                          <div className="text-2xs text-amber-300/90 mt-1 max-w-[320px] line-clamp-2" title={lead.reviewReasons.join('\n')}>
                            {lead.reviewReasons[0]}
                            {lead.reviewReasons.length > 1 && <span className="text-slate-500"> · +{lead.reviewReasons.length - 1} more</span>}
                          </div>
                        )}
                      </td>

                      {/* Temperature (Hot / Warm / Cold) — no numeric score in Milestone 2 */}
                      <td className="px-4 py-3.5">
                        <span
                          title={lead.temperature ? undefined : 'Not classified yet — the AI call classifies the lead'}
                          className={`text-xs font-bold uppercase px-2 py-0.5 rounded-full inline-flex items-center gap-1 whitespace-nowrap ${temperatureTone(lead.temperature)}`}
                        >
                          {lead.temperature ?? 'Not classified'}
                        </span>
                      </td>

                      {/* Budget — what they said they can spend. A value, not a call to action. */}
                      <td className="px-4 py-3.5">
                        {budget ? (
                          <span className="text-slate-200 font-medium whitespace-nowrap">{budget}</span>
                        ) : (
                          <span className="text-slate-600">{DASH}</span>
                        )}
                      </td>

                      {/* Source — where the lead actually came from (see sourceLabel); the form's own name on hover. */}
                      <td className="px-4 py-3.5">
                        {(() => {
                          const SourceIcon = sourceIcon(lead);
                          return (
                            <span title={lead.source?.name ?? undefined} className="inline-flex items-center gap-1.5 text-slate-200 font-medium capitalize whitespace-nowrap">
                              <SourceIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              {sourceLabel(lead)}
                            </span>
                          );
                        })()}
                      </td>

                      {/* Agent — the current assignment, or honestly unassigned. */}
                      <td className="px-4 py-3.5">
                        {lead.assignedAgent ? (
                          <span
                            className="text-slate-200 font-medium whitespace-nowrap"
                            title={`Assigned ${lead.assignedAgent.assignmentType} · ${formatDateTime(lead.assignedAgent.assignedAt)}`}
                          >
                            {lead.assignedAgent.name}
                            {lead.assignedAgent.id === user?.id && <span className="text-slate-500 font-normal"> (You)</span>}
                          </span>
                        ) : (
                          <span className="text-slate-500">Unassigned</span>
                        )}
                      </td>

                      {/* Status — read-only pill; hover shows why (e.g. a failed/unanswered call) */}
                      <td className="px-4 py-3.5">
                        <span
                          title={lead.statusReason || undefined}
                          className={`inline-flex items-center gap-1.5 whitespace-nowrap text-2xs font-semibold pl-2 pr-2.5 py-1 rounded-full ${statusTone(lead.status)}${lead.statusReason ? ' cursor-help' : ''}`}
                        >
                          <span aria-hidden className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot(lead.status)}`} />
                          {statusLabel(lead.status)}
                        </span>
                        {followUpReasonLabel(lead.status, lead.followUpReason) && (
                          <p className="text-2xs text-slate-400 mt-1">
                            {followUpReasonLabel(lead.status, lead.followUpReason)}
                          </p>
                        )}
                        {(() => {
                          const line = outreachLine(lead.outreach, noLine !== null);
                          return line ? (
                            <p className={`text-2xs mt-1 flex items-center gap-1 whitespace-nowrap ${line.tone}`} title={line.title}>
                              <line.Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
                              {line.text}
                            </p>
                          ) : null;
                        })()}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <IconButton
                            variant="secondary"
                            size="sm"
                            onClick={() => openLead(lead)}
                            aria-label="Open Full Dossier"
                            className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                            icon={<ChevronRight />}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : stats?.total === 0 && !error ? (
                <tr>
                  <td colSpan={cols} className="px-4 py-12 text-center space-y-2">
                    <Webhook className="w-6 h-6 text-slate-600 mx-auto" />
                    <div className="text-xs text-slate-400">No live leads yet.</div>
                    <div className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                      Add a lead to get started.
                    </div>
                  </td>
                </tr>
              ) : (
                <tr>
                  <td colSpan={cols} className="px-4 py-12 text-center text-slate-500">
                    {(reviewing || savedTab) && !debouncedSearch && sourceFilter === 'all' && agentFilter === 'all'
                      ? reviewing
                        ? 'Nothing is waiting for review.'
                        : 'No saved leads. Leads you import or approve with Save only show up here.'
                      : 'No leads match the selected criteria.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {starting && (
        <StartOutreachModal
          selection={startSelection}
          count={pickedCount}
          onClose={() => setStarting(false)}
          onStarted={(result, config) => {
            (result.started > 0 ? toast.success : toast.info)(withProgressLink(startedMessage(result, config), result.outreach && result.started > 0 ? toOutreach : null));
            setStarting(false);
            setPicked(new Set());
            setAllMatching(false);
            window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
          }}
        />
      )}
      {confirmApprove && outreachConfig && (
        <ApproveOutreachModal
          count={picked.size}
          flaggedLeftOut={0}
          rejoining={rejoining}
          config={outreachConfig}
          busy={approving}
          error={approveError}
          onClose={() => {
            setConfirmApprove(false);
            setApproveError(null);
          }}
          onConfirm={(choice) => void approveWithChoice(choice)}
        />
      )}
      {confirmApprove && !outreachConfig && (
        <ConfirmDialog
          title={`Approve ${picked.size} ${picked.size === 1 ? 'lead' : 'leads'}?`}
          icon={<CheckCircle2 className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />}
          confirmLabel={`Approve ${picked.size} ${picked.size === 1 ? 'lead' : 'leads'}`}
          onConfirm={approvePicked}
          onCancel={() => setConfirmApprove(false)}
          onDone={() => setConfirmApprove(false)}
        >
          <p>Your new-lead outreach starts for them: the AI calls and texts them within your contact hours.</p>
          <SendLineNoteIfBlocked after="They are approved now, and calls and texts start once it is connected." onNavigate={() => setConfirmApprove(false)} />
          {rejoining > 0 && <p>{rejoinLine(rejoining, picked.size)}</p>}
          <p className="text-slate-400">A lead without a phone number that can be called, or one that asked not to be contacted, stays paused.</p>
        </ConfirmDialog>
      )}

      {/* Outside the card: its overflow-hidden would clip the rows-per-page menu, which opens upwards. */}
      {meta && (
        <Pagination
          meta={meta}
          itemLabel={meta.total === 1 ? 'lead' : 'leads'}
          disabled={refreshing}
          onPageChange={setPage}
          onPageSizeChange={changePageSize}
        />
      )}

    </div>
  );
};
