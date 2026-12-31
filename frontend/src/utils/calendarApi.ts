import { apiFetch } from '../lib/api';

export type CalendarProviderId = 'calendly' | 'cal';

export type WorkspaceRole = 'owner' | 'admin' | 'member';

export type WorkspaceType = 'organization' | 'team' | 'personal';

export interface CalendarConnection {
  status: 'active' | 'error';
  accountEmail: string | null;
  accountName: string | null;
  workspaceType: WorkspaceType;
  workspaceName: string | null;
  workspaceRole: WorkspaceRole | null;
  connectedAt: string;
  /** When its data was last synced from the provider; null before the first sync. */
  syncedAt?: string | null;
  lastError: string | null;
  /** 'integrations' when it was connected on the Integrations page (through Nango) and is reconnected there. */
  managedBy?: 'integrations' | 'calendar';
}

export interface OrganizationCalendarStatus {
  provider: CalendarProviderId | null;
  connection: CalendarConnection | null;
}

/**
 * What an AGENT sees. Two facts, neither of them actionable by them: has the
 * office connected Calendly, and am I on it? Nothing about the office's
 * credentials reaches this shape.
 */
export interface CalendarStatus {
  organizationConnected: boolean;
  /**
   * Which provider the office connected, or null. The agent's screen names the
   * tool they are actually expected to log into.
   */
  provider: CalendarProviderId | null;
  syncEnabled: boolean;
  /** This agent's id on that provider, or null when they are not linked. */
  schedulingUserId: string | null;
  /** This agent's own booking page, when they have one. */
  schedulingUrl: string | null;
  lastSyncedAt: string | null;
}

export interface CalendarMember {
  externalId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  schedulingUrl: string | null;
  timezone: string | null;
  userId: string | null;
  userName: string | null;
  /** Working hours in their calendar, as last synced; null when unknown. */
  schedule: MemberSchedule | null;
}

export interface MemberSchedule {
  timezone: string | null;
  /** '0' = Sunday .. '6' = Saturday → 'HH:MM' spans, wall-clock in `timezone`. Missing day = off. */
  weekly: Record<string, { from: string; to: string }[]>;
}

export type PoolingType = 'round_robin' | 'collective' | 'managed' | 'multi_pool';

export interface CalendarEventType {
  id: string;
  name: string;
  durationMinutes: number;
  bookingUrl: string | null;
  poolingType: PoolingType | null;
  hostName: string | null;
  /** `#rrggbb` from the provider, or null. */
  color: string | null;
}

export type MeetingStatus = 'scheduled' | 'pending' | 'canceled';

export interface MeetingPerson {
  name: string;
  email: string | null;
  timezone: string | null;
}

/** A meeting someone booked on one of the workspace's meeting types. */
export interface BookedMeeting {
  id: string;
  /** Matches `CalendarEventType.id`; null when the provider did not say. */
  eventTypeId: string | null;
  title: string;
  start: string;
  end: string;
  /** The host's timezone: the clock the meeting was set in. */
  timezone: string | null;
  status: MeetingStatus;
  /** Who booked. */
  invitees: MeetingPerson[];
  hosts: MeetingPerson[];
  /** Video call link (Zoom, Meet, Teams, Cal Video…). Always http(s). */
  meetingUrl: string | null;
  /** Address, phone number or note when the place is not a link. */
  location: string | null;
  rescheduleUrl: string | null;
  cancelUrl: string | null;
  canceledReason: string | null;
}

export interface MeetingTypesReport {
  eventTypes: CalendarEventType[];
  /** Oldest first, from two weeks ago to a month ahead. */
  meetings: BookedMeeting[];
  meetingsWindow: { from: string; to: string };
  /** When the booked meetings were last synced from the provider into the database. */
  meetingsSyncedAt: string | null;
  /** Set when meeting types loaded but booked meetings did not. */
  meetingsError: string | null;
}

export interface AvailabilityDay {
  /** 0 = Sunday .. 6 = Saturday. */
  dayOfWeek: number;
  isAvailable: boolean;
  /** 'HH:MM', wall-clock in `timezone` below. */
  startTime: string;
  endTime: string;
}

export interface Availability {
  /** The agent's own timezone. These times are not UTC and not the browser's. */
  timezone: string;
  days: AvailabilityDay[];
  /** Where the member came from: made in RealtyVA (web), or brought in from a calendar. */
  source?: 'web' | 'calendly' | 'cal';
  /** False for a member from a calendar: nobody changes those hours in RealtyVA. */
  editable?: boolean;
}

export interface Appointment {
  id: string;
  leadId: string;
  leadName: string;
  leadEmail: string | null;
  leadPhone: string | null;
  leadStatus: string;
  agentId: string;
  agentName: string;
  provider: string;
  externalEventId: string | null;
  startTime: string;
  endTime: string;
  /** scheduled | rescheduled | cancelled | completed | no_show */
  status: string;
  appointmentType: string | null;
  meetingUrl: string | null;
  notes: string | null;
  cancelUrl: string | null;
  rescheduleUrl: string | null;
  canceledReason: string | null;
  createdAt: string;
}

// --- the organization's scheduling account ----------------------------------

const ORG_CALENDAR = '/org-settings/calendar';

export const getOrganizationCalendar = (): Promise<OrganizationCalendarStatus> =>
  apiFetch<OrganizationCalendarStatus>(ORG_CALENDAR, { auth: true });

export const disconnectOrganizationCalendar = (): Promise<void> =>
  apiFetch<void>(ORG_CALENDAR, { method: 'DELETE', auth: true });

export const listCalendarMembers = (): Promise<CalendarMember[]> =>
  apiFetch<CalendarMember[]>(`${ORG_CALENDAR}/members`, { auth: true });

export interface AddedAgent {
  user: { id: string; name: string; email: string };
  /** Their working hours were copied from their calendar, or are the organization's defaults. */
  workingHoursFrom: CalendarProviderId | 'organization';
  credentialsEmail?: { sent: boolean; to: string; reason?: string };
}

export const addCalendarMemberAsAgent = (externalId: string): Promise<AddedAgent> =>
  apiFetch<AddedAgent>(`${ORG_CALENDAR}/members/add-agent`, { method: 'POST', body: { externalId }, auth: true });

export interface CalendarSyncState {
  syncedAt: string | null;
  syncing: boolean;
  error: string | null;
}

export const syncCalendar = (): Promise<{ outcome: 'synced' | 'busy' | 'skipped'; sync: CalendarSyncState }> =>
  apiFetch(`${ORG_CALENDAR}/sync`, { method: 'POST', auth: true });


export const getMeetingTypes = (): Promise<MeetingTypesReport> =>
  apiFetch<MeetingTypesReport>(`${ORG_CALENDAR}/event-types`, { auth: true });

// --- the agent's own calendar ------------------------------------------------

export const getMyCalendar = (): Promise<CalendarStatus> =>
  apiFetch<CalendarStatus>('/agents/me/calendar', { auth: true });

export const getMyAvailability = (): Promise<Availability> =>
  apiFetch<Availability>('/agents/me/availability', { auth: true });

export const saveMyAvailability = (days: AvailabilityDay[]): Promise<Availability> =>
  apiFetch<Availability>('/agents/me/availability', {
    method: 'PUT',
    body: { days },
    auth: true,
  });

// --- the owner's view --------------------------------------------------------

export const listAppointments = (params?: {
  from?: string;
  to?: string;
  status?: string;
  agentId?: string;
  leadId?: string;
}): Promise<Appointment[]> => {
  const q = new URLSearchParams();
  if (params?.from) q.set('from', params.from);
  if (params?.to) q.set('to', params.to);
  if (params?.status) q.set('status', params.status);
  if (params?.agentId) q.set('agentId', params.agentId);
  if (params?.leadId) q.set('leadId', params.leadId);
  const suffix = q.toString() ? `?${q.toString()}` : '';
  return apiFetch<Appointment[]>(`/appointments${suffix}`, { auth: true });
};

// --- shared helpers ----------------------------------------------------------

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------------------------------------------------------------------------
// Booking for a lead
// ---------------------------------------------------------------------------

/** Why a lead cannot be booked yet — see LeadBookingService on the backend. */
export type LeadBookingBlocker = 'no_agent' | 'no_calendar' | 'agent_not_linked' | 'no_event_types';

export interface LeadBookingOptions {
  agent: { id: string; name: string } | null;
  provider: 'calendly' | 'cal' | null;
  /** Every event type the assigned agent hosts (own and shared), as links pre-filled for this lead. */
  eventTypes: { id: string; name: string; durationMinutes: number; bookingUrl: string; poolingType: PoolingType | null }[];
  blocker: LeadBookingBlocker | null;
}

export const getLeadBookingOptions = (leadId: string) =>
  apiFetch<LeadBookingOptions>(`/leads/${leadId}/booking-options`, { auth: true });

export const getLeadAppointments = (leadId: string) =>
  apiFetch<Appointment[]>(`/leads/${leadId}/appointments`, { auth: true });
