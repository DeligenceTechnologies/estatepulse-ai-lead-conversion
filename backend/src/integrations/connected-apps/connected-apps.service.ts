import { Injectable } from '@nestjs/common';
import { IntegrationStatus, type CalendarProvider } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { inUse } from '@/calendar/connection/connection-state';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PERMISSIONS } from '@/role/permissions';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { CAL_COM_PROVIDER } from '../adapters/cal-com/cal-com.adapter';
import { CALENDLY_PROVIDER } from '../adapters/calendly/calendly.adapter';

/** connected: working. needs_reconnect: the app stopped accepting us; someone has to sign in again. error: it fails for another reason. syncing: a sync is running now. */
export type AppState = 'connected' | 'needs_reconnect' | 'error' | 'syncing';

export interface ConnectedApp {
  /** The connection row; stable for the UI's list keys. */
  id: string;
  provider: string;
  label: string;
  /** The account it is connected to, for people who may see integrations. */
  account: string | null;
  state: AppState;
  lastSyncAt: string | null;
  /** What is wrong and what it stops, in plain words; null when connected. */
  message: string | null;
  /** Only what a broken connection stops, for places that already say it is broken; null when connected. */
  impact: string | null;
  /** The app page where it is fixed. */
  reconnectPath: string;
}

export interface ConnectedAppsDTO {
  apps: ConnectedApp[];
  /** Whether this user may reconnect (integration.update); everyone sees the states. */
  canReconnect: boolean;
}

const TELNYX_IMPACT = 'AI calls and text messages to leads are failing.';
const CALENDAR_IMPACT = 'Leads cannot book meetings, and meetings are not syncing.';
const CALENDAR_LABEL: Record<CalendarProvider, string> = { calendly: 'Calendly', cal: 'Cal.com' };
/** The Nango provider each calendar connection comes through, so one calendar is listed once. */
const CALENDAR_NANGO: Record<CalendarProvider, string> = { calendly: CALENDLY_PROVIDER, cal: CAL_COM_PROVIDER };

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const latest = (...dates: (Date | null | undefined)[]): Date | null =>
  dates.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

/**
 * Every app the office has connected, in one list, with whether it works: Telnyx
 * (integrations), the Nango marketplace connections, and the calendar in use.
 * The sidebar, the activity panel and the assistant all read this.
 */
@Injectable()
export class ConnectedAppsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: AdapterRegistry,
  ) {}

  /** The name a provider shows under ("HubSpot"); its Nango name when no adapter claims it. */
  labelOf(provider: string): string {
    return this.adapters.get(provider)?.displayName ?? provider;
  }

  async list(auth: AuthContext): Promise<ConnectedAppsDTO> {
    const orgId = auth.organizationId;
    const showAccount = auth.permissions.includes(PERMISSIONS.INTEGRATION_READ);
    const [telnyx, connections, calendar] = await Promise.all([
      this.prisma.integration.findMany({
        where: { orgId, provider: 'telnyx', revokedAt: null, status: { in: [IntegrationStatus.active, IntegrationStatus.invalid] } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, status: true, label: true, accountEmail: true, accountName: true, phoneNumber: true, lastVerifiedAt: true, lastErrorCode: true },
      }),
      this.prisma.integrationConnection.findMany({
        where: { orgId, status: { not: 'disconnected' } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          provider: true,
          status: true,
          accountName: true,
          accountEmail: true,
          lastSyncedAt: true,
          lastErrorMessage: true,
          syncRuns: { orderBy: { queuedAt: 'desc' }, take: 1, select: { status: true, errorMessage: true, finishedAt: true } },
        },
      }),
      this.prisma.calendarConnection.findFirst({
        where: inUse(orgId),
        select: { id: true, provider: true, status: true, accountEmail: true, accountName: true, lastError: true, syncError: true, meetingsError: true, syncedAt: true, meetingsSyncedAt: true },
      }),
    ]);

    const apps: ConnectedApp[] = telnyx.map((i) => {
      const broken = i.status === IntegrationStatus.invalid || !!i.lastErrorCode;
      return {
        id: i.id,
        provider: 'telnyx',
        label: 'Telnyx',
        account: showAccount ? i.label || i.accountEmail || i.accountName || i.phoneNumber || null : null,
        state: broken ? 'needs_reconnect' : 'connected',
        lastSyncAt: iso(i.lastVerifiedAt),
        message: broken ? `Telnyx stopped accepting the connection. ${TELNYX_IMPACT}` : null,
        impact: broken ? TELNYX_IMPACT : null,
        reconnectPath: '/settings?tab=telnyx',
      };
    });

    for (const c of connections) {
      // The calendar in use is listed below from its own connection, with its sync state.
      if (calendar && CALENDAR_NANGO[calendar.provider] === c.provider) continue;
      const label = this.labelOf(c.provider);
      const run = c.syncRuns[0];
      let state: AppState = 'connected';
      let message: string | null = null;
      if (c.status === 'reauth_required') {
        state = 'needs_reconnect';
        message = `${label} stopped accepting the connection. Leads are not syncing with ${label}.`;
      } else if (run?.status === 'queued' || run?.status === 'running') {
        state = 'syncing';
      } else if (c.status === 'error' || run?.status === 'failed') {
        state = 'error';
        const reason = run?.status === 'failed' ? run.errorMessage : c.lastErrorMessage;
        message = `The last sync failed${reason ? `: ${reason}` : ''}.`;
      }
      apps.push({
        id: c.id,
        provider: c.provider,
        label,
        account: showAccount ? c.accountName || c.accountEmail || null : null,
        state,
        lastSyncAt: iso(latest(run?.finishedAt, c.lastSyncedAt)),
        message,
        impact: state === 'connected' || state === 'syncing' ? null : message,
        reconnectPath: '/integrations',
      });
    }

    if (calendar) {
      const label = CALENDAR_LABEL[calendar.provider];
      const syncProblem = calendar.syncError ?? calendar.meetingsError;
      const syncMessage = syncProblem ? `Syncing with ${label} is failing: ${syncProblem}` : null;
      apps.push({
        id: calendar.id,
        provider: calendar.provider,
        label,
        account: showAccount ? (calendar.accountEmail ?? calendar.accountName ?? null) : null,
        state: calendar.status === 'error' ? 'needs_reconnect' : syncProblem ? 'error' : 'connected',
        lastSyncAt: iso(latest(calendar.syncedAt, calendar.meetingsSyncedAt)),
        message: calendar.status === 'error' ? `${label} stopped accepting the connection. ${CALENDAR_IMPACT}` : syncMessage,
        impact: calendar.status === 'error' ? CALENDAR_IMPACT : syncMessage,
        reconnectPath: '/settings?tab=calendar',
      });
    }

    return { apps, canReconnect: auth.permissions.includes(PERMISSIONS.INTEGRATION_UPDATE) };
  }
}
