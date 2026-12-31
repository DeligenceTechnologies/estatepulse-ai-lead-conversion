import { Injectable, Logger } from '@nestjs/common';
import { IntegrationProvider, IntegrationStatus, Prisma, type Integration } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ConnectionAlertService } from '@/common/service/connection-alert.service';
import { SecretBoxService } from '@/common/service/secret-box.service';
import { aad } from '@/common/utils/crypto';
import { normalizePhone } from './phone';
import { isTelnyxKeyRejected, telnyx } from './telnyx-api';

const TELNYX_API = 'https://api.telnyx.com/v2';

export interface TelnyxCreds {
  label: string;
  apiKey: string;
  publicKey: string;
  connectionId: string;
  messagingProfileId: string;
  fromNumber: string;
  assistantId: string;
  connectedAt: string | null;
  /** Telnyx refused this key on a live call or text, and the owners were told. */
  keyRejected?: boolean;
}

interface TelnyxConfig {
  publicKey?: string;
  connectionId?: string;
  messagingProfileId?: string;
  assistantId?: string;
}

export interface TelnyxPublicStatus {
  accountId: string;
  label: string;
  accountCount: number;
  connected: boolean;
  hasAssistant: boolean;
  hasIntegration: boolean;
  status: string;
  apiKeyMasked: string;
  connectionId: string;
  messagingProfileId: string;
  hasMessaging: boolean;
  hasPublicKey: boolean;
  fromNumber: string;
  assistantId: string;
  connectedAt: string | null;
}

export interface TelnyxAccount {
  id: string;
  label: string;
  apiKeyMasked: string;
  fromNumber: string;
  assistantId: string;
  connectionId: string;
  messagingProfileId: string;
  hasMessaging: boolean;
  hasPublicKey: boolean;
  active: boolean;
  connectedAt: string | null;
}

const PROVIDER = IntegrationProvider.telnyx;
/** integrations.last_error_code while Telnyx is refusing the active key; latches the owners' alert. */
const KEY_REJECTED = 'TELNYX_KEY_REJECTED';
/** How often a refused key is tried again (recheckRejectedKey). */
export const KEY_RECHECK_MS = 15 * 60_000;
const mask = (key: string): string => (key ? `${key.slice(0, 6)}…${key.slice(-4)}` : '');

/**
 * The organization's own Telnyx accounts. Several may be on file (one per
 * market, say) but exactly one is active, and every call and text goes
 * through it; a partial unique index holds that, and every write that
 * activates an account switches the others off first, in one transaction.
 */
@Injectable()
export class TelnyxCredentialsService {
  private readonly logger = new Logger(TelnyxCredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly connectionAlerts: ConnectionAlertService,
  ) {}

  async getCreds(orgId: string): Promise<TelnyxCreds | null> {
    const row = await this.activeRow(orgId);
    return row ? this.fromRow(row) : null;
  }

  /**
   * Telnyx refused the active key on a live call or text. Flags the account and
   * emails the owners once; later refusals of the same key stay quiet until it
   * works again (keyAccepted) or a key is saved.
   */
  async keyRejected(orgId: string): Promise<void> {
    const row = await this.activeRow(orgId);
    if (!row) return;
    const brokenAt = new Date();
    const flagged = await this.prisma.integration.updateMany({
      where: { id: row.id, orgId, status: IntegrationStatus.active, OR: [{ lastErrorCode: null }, { lastErrorCode: { not: KEY_REJECTED } }] },
      data: { lastErrorCode: KEY_REJECTED, lastErrorAt: brokenAt },
    });
    if (flagged.count === 0) return;
    this.connectionAlerts.connectionBroken({
      orgId,
      connectionId: row.id,
      providerLabel: 'Telnyx',
      account: row.label || row.phoneNumber,
      impact: 'AI calls and text messages to leads are failing.',
      reconnectPath: '/ai-settings',
      brokenAt,
    });
  }

  /** A call or text went through with a key flagged as refused: clear the flag so a later refusal alerts again. */
  async keyAccepted(orgId: string, creds: TelnyxCreds): Promise<void> {
    if (!creds.keyRejected) return;
    await this.prisma.integration.updateMany({
      where: { orgId, provider: PROVIDER, status: IntegrationStatus.active, lastErrorCode: KEY_REJECTED },
      data: { lastErrorCode: null, lastErrorAt: null },
    });
  }

  /**
   * The key was refused: at most once per KEY_RECHECK_MS per office, ask Telnyx with it again (a cheap
   * read). True when it works now, and the flag is cleared, so held steps go on without anyone saving
   * the key again. The check is claimed first (lastErrorAt moved on), so many runners ask Telnyx once.
   */
  async recheckRejectedKey(orgId: string): Promise<boolean> {
    const row = await this.activeRow(orgId);
    if (!row || row.lastErrorCode !== KEY_REJECTED) return false;
    const claimed = await this.prisma.integration.updateMany({
      where: { id: row.id, lastErrorCode: KEY_REJECTED, OR: [{ lastErrorAt: null }, { lastErrorAt: { lt: new Date(Date.now() - KEY_RECHECK_MS) } }] },
      data: { lastErrorAt: new Date() },
    });
    if (claimed.count === 0) return false;
    const creds = this.fromRow(row);
    if (!creds.apiKey) return false;
    try {
      await telnyx(creds.apiKey, '/balance');
    } catch (error) {
      if (!isTelnyxKeyRejected(error)) this.logger.warn(`Telnyx key recheck for org ${orgId} did not answer: ${(error as Error).message}`);
      return false;
    }
    await this.keyAccepted(orgId, creds);
    this.logger.log(`Telnyx accepts the key of org ${orgId} again: held texts and calls go on`);
    return true;
  }

  async isConnected(orgId: string): Promise<boolean> {
    return Boolean((await this.getCreds(orgId))?.apiKey);
  }

  /** The organization whose active account sends from `phoneNumber`. */
  async orgForNumber(phoneNumber: string): Promise<string | null> {
    const rows = await this.prisma.integration.findMany({
      where: { provider: PROVIDER, phoneNumber, revokedAt: null },
      select: { orgId: true, status: true },
    });
    return (rows.find((r) => r.status === IntegrationStatus.active) ?? rows[0])?.orgId ?? null;
  }

  /**
   * A phone number serves one office: its texts and calls come back to the office that holds it.
   * Refuses a number another office has in use, before anything is changed at Telnyx or saved
   * (QA M-1: this used to surface as a 500 from the unique index). Never names the other office.
   */
  async assertNumberFree(orgId: string, fromNumber: string): Promise<void> {
    const phoneNumber = normalizePhone(fromNumber);
    if (!phoneNumber) return;
    const other = await this.prisma.integration.findFirst({
      where: { provider: PROVIDER, phoneNumber, status: IntegrationStatus.active, NOT: { orgId } },
      select: { id: true },
    });
    if (other) throw new AppError('CONFLICT', NUMBER_TAKEN);
  }

  /** Updates the account in use (or the most recent one), creating it on first save. */
  async saveCreds(orgId: string, patch: Partial<TelnyxCreds>): Promise<TelnyxCreds> {
    const existing = (await this.activeRow(orgId)) ?? (await this.latestRow(orgId));
    const current = existing ? this.fromRow(existing) : null;
    const next = { ...(current ?? emptyCreds()), ...patch };
    await this.assertNumberFree(orgId, next.fromNumber);
    return this.prisma
      .$transaction(async (tx) => {
        await this.deactivateAll(tx, orgId, existing?.id);
        const row = existing
          ? await tx.integration.update({ where: { id: existing.id }, data: { ...this.columns(orgId, existing.id, next), status: IntegrationStatus.active } })
          : await this.insert(tx, orgId, next);
        return this.fromRow(row);
      })
      .catch(numberTaken);
  }

  async createAccount(orgId: string, creds: Partial<TelnyxCreds>): Promise<string> {
    await this.assertNumberFree(orgId, creds.fromNumber ?? '');
    return this.prisma
      .$transaction(async (tx) => {
        await this.deactivateAll(tx, orgId);
        return (await this.insert(tx, orgId, { ...emptyCreds(), ...creds })).id;
      })
      .catch(numberTaken);
  }

  async listAccounts(orgId: string): Promise<TelnyxAccount[]> {
    const rows = await this.prisma.integration.findMany({ where: { orgId, provider: PROVIDER, revokedAt: null }, orderBy: { createdAt: 'asc' } });
    return rows
      .map((row) => {
        const c = this.fromRow(row);
        return {
          id: row.id,
          label: c.label,
          apiKeyMasked: mask(c.apiKey),
          fromNumber: c.fromNumber,
          assistantId: c.assistantId,
          connectionId: c.connectionId,
          messagingProfileId: c.messagingProfileId,
          hasMessaging: Boolean(c.messagingProfileId),
          hasPublicKey: Boolean(c.publicKey),
          active: row.status === IntegrationStatus.active,
          connectedAt: c.connectedAt,
        };
      })
      .sort((a, b) => Number(b.active) - Number(a.active));
  }

  async activateAccount(orgId: string, id: string): Promise<void> {
    const row = await this.ownedRow(orgId, id);
    await this.assertNumberFree(orgId, row.phoneNumber ?? '');
    await this.prisma
      .$transaction(async (tx) => {
        await this.deactivateAll(tx, orgId, id);
        await tx.integration.update({ where: { id }, data: { status: IntegrationStatus.active } });
      })
      .catch(numberTaken);
  }

  async renameAccount(orgId: string, id: string, label: string): Promise<void> {
    await this.ownedRow(orgId, id);
    await this.prisma.integration.update({ where: { id }, data: { label } });
  }

  async deleteAccount(orgId: string, id: string): Promise<void> {
    await this.ownedRow(orgId, id);
    await this.prisma.integration.delete({ where: { id } });
  }

  /** Switches every account off; the saved credentials stay for a later reconnect. */
  async clearCreds(orgId: string): Promise<void> {
    await this.prisma.integration.updateMany({ where: { orgId, provider: PROVIDER }, data: { status: IntegrationStatus.inactive } });
  }

  async reconnect(orgId: string, accountId?: string): Promise<void> {
    const target = accountId ? await this.ownedRow(orgId, accountId) : await this.latestRow(orgId);
    if (target) await this.activateAccount(orgId, target.id);
  }

  async publicStatus(orgId: string): Promise<TelnyxPublicStatus> {
    const rows = await this.prisma.integration.findMany({
      where: { orgId, provider: PROVIDER, revokedAt: null },
      orderBy: { updatedAt: 'desc' },
    });
    const row = rows.find((r) => r.status === IntegrationStatus.active) ?? rows[0] ?? null;
    const active = row?.status === IntegrationStatus.active;
    const c = row ? this.fromRow(row) : null;
    return {
      accountId: row?.id ?? '',
      label: c?.label ?? '',
      accountCount: rows.length,
      connected: Boolean(c?.apiKey && active),
      hasAssistant: Boolean(c?.assistantId && active),
      hasIntegration: Boolean(row),
      status: row ? row.status : 'none',
      apiKeyMasked: c && active ? mask(c.apiKey) : '',
      connectionId: c?.connectionId ?? '',
      messagingProfileId: c?.messagingProfileId ?? '',
      hasMessaging: Boolean(c && active && c.messagingProfileId),
      hasPublicKey: Boolean(c?.publicKey),
      fromNumber: c?.fromNumber ?? '',
      assistantId: c && active ? c.assistantId : '',
      connectedAt: c?.connectedAt ?? null,
    };
  }

  /** The Call Control application calls are placed through: one with a webhook URL if there is one. */
  async findCallControlApp(apiKey: string): Promise<string> {
    return apiKey ? pickCallControlApp(await this.listCallControlApps(apiKey)) : '';
  }

  /** The messaging profiles on the account behind a key. Empty when Telnyx cannot be asked. */
  async listMessagingProfiles(apiKey: string): Promise<{ id: string; name: string; webhookUrl: string }[]> {
    if (!apiKey) return [];
    try {
      const res = await fetch(`${TELNYX_API}/messaging_profiles?page[size]=50`, { headers: { Authorization: `Bearer ${apiKey}` } });
      if (!res.ok) return [];
      const profiles = ((await res.json()) as { data?: { id?: string; name?: string; webhook_url?: string | null }[] }).data ?? [];
      return profiles.filter((p) => p.id).map((p) => ({ id: String(p.id), name: String(p.name ?? ''), webhookUrl: String(p.webhook_url ?? '') }));
    } catch {
      return [];
    }
  }

  /** The number as Telnyx has it: its id and the messaging profile it sits on ('' when none). */
  async numberMessaging(apiKey: string, fromNumber: string): Promise<{ numberId: string; profileId: string } | null> {
    if (!apiKey || !fromNumber) return null;
    try {
      const res = await fetch(`${TELNYX_API}/phone_numbers?filter[phone_number]=${encodeURIComponent(fromNumber)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!res.ok) return null;
      const n = ((await res.json()) as { data?: { id?: string; messaging_profile_id?: string | null }[] }).data?.[0];
      return n?.id ? { numberId: String(n.id), profileId: n.messaging_profile_id ? String(n.messaging_profile_id) : '' } : null;
    } catch {
      return null;
    }
  }

  /**
   * The messaging profile a connection texts through, and whether the number has to be put on it.
   * A number is never moved off the profile it already sits on unless the user named another one:
   * moving it sends replies and STOPs to that profile's webhook, which may be someone else's server.
   * With no profile on the number and more than one on the account, the user has to choose.
   */
  async resolveMessagingProfile(apiKey: string, fromNumber: string, chosen?: string): Promise<{ id: string; numberId: string; move: boolean }> {
    const [profiles, number] = await Promise.all([this.listMessagingProfiles(apiKey), this.numberMessaging(apiKey, fromNumber)]);
    const current = number?.profileId ?? '';
    const numberId = number?.numberId ?? '';
    if (chosen) {
      if (profiles.length && !profiles.some((p) => p.id === chosen)) {
        throw new AppError('VALIDATION_ERROR', 'That messaging profile is not on this Telnyx account. Open Advanced settings and choose one from the list.');
      }
      return { id: chosen, numberId, move: chosen !== current };
    }
    if (current) return { id: current, numberId, move: false };
    if (profiles.length === 1) return { id: profiles[0].id, numberId, move: true };
    if (profiles.length > 1) {
      const names = profiles.map((p) => `${p.name || 'Unnamed'} (${p.id})`).join(', ');
      throw new AppError(
        'VALIDATION_ERROR',
        `This number is not on a messaging profile yet and your Telnyx account has ${profiles.length}. Open Advanced settings and choose the one this number should text from: ${names}.`,
      );
    }
    return { id: '', numberId, move: false };
  }

  /**
   * Puts the number on a messaging profile and asks Telnyx again to make sure it is there.
   * Throws with what to do when Telnyx refuses or the number is still elsewhere.
   */
  async applyMessagingProfile(apiKey: string, fromNumber: string, numberId: string, profileId: string): Promise<void> {
    const fail = (why: string) =>
      new AppError('UPSTREAM_ERROR', `Texting was not set up: ${fromNumber} could not be put on that messaging profile. ${why} Nothing was saved.`);
    if (!numberId) throw fail('Telnyx did not return the number.');
    let res: Response;
    try {
      res = await fetch(`${TELNYX_API}/phone_numbers/${numberId}/messaging`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_profile_id: profileId }),
      });
    } catch {
      throw fail('Telnyx could not be reached. Try again.');
    }
    if (!res.ok) throw fail(`Telnyx refused the change (${res.status}). Check that this number can send SMS in your Telnyx account.`);
    const after = await this.numberMessaging(apiKey, fromNumber);
    if (after?.profileId !== profileId) throw fail('Telnyx still shows the number on a different profile. Try again, or move it in Telnyx → Numbers.');
  }

  /** The stored connection id, re-discovered when Telnyx no longer has it. */
  async ensureConnectionId(orgId: string, creds: TelnyxCreds): Promise<string> {
    if (!creds.apiKey) return creds.connectionId;
    const apps = await this.listCallControlApps(creds.apiKey);
    if (!apps.length || apps.some((a) => String(a.id) === creds.connectionId)) return creds.connectionId;
    const id = pickCallControlApp(apps);
    if (id && id !== creds.connectionId) await this.saveCreds(orgId, { connectionId: id });
    return id || creds.connectionId;
  }

  private async listCallControlApps(apiKey: string): Promise<{ id?: string; active?: boolean; webhook_event_url?: string }[]> {
    try {
      const res = await fetch(`${TELNYX_API}/call_control_applications?page[size]=50`, { headers: { Authorization: `Bearer ${apiKey}` } });
      return res.ok ? (((await res.json()) as { data?: [] }).data ?? []) : [];
    } catch {
      return [];
    }
  }

  private activeRow(orgId: string) {
    return this.prisma.integration.findFirst({ where: { orgId, provider: PROVIDER, status: IntegrationStatus.active, revokedAt: null } });
  }

  private latestRow(orgId: string) {
    return this.prisma.integration.findFirst({ where: { orgId, provider: PROVIDER, revokedAt: null }, orderBy: { updatedAt: 'desc' } });
  }

  private async ownedRow(orgId: string, id: string): Promise<Integration> {
    const row = await this.prisma.integration.findFirst({ where: { id, orgId, provider: PROVIDER } });
    if (!row) throw new AppError('NOT_FOUND', 'Telnyx account not found.');
    return row;
  }

  private deactivateAll(tx: Prisma.TransactionClient, orgId: string, exceptId?: string) {
    return tx.integration.updateMany({
      where: { orgId, provider: PROVIDER, status: IntegrationStatus.active, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      data: { status: IntegrationStatus.inactive },
    });
  }

  private insert(tx: Prisma.TransactionClient, orgId: string, creds: TelnyxCreds) {
    const id = randomUUID();
    return tx.integration.create({
      data: { id, orgId, provider: PROVIDER, status: IntegrationStatus.active, ...this.columns(orgId, id, creds) },
    });
  }

  private columns(orgId: string, id: string, c: TelnyxCreds) {
    const config: TelnyxConfig = {
      publicKey: c.publicKey,
      connectionId: c.connectionId,
      messagingProfileId: c.messagingProfileId,
      assistantId: c.assistantId,
    };
    return {
      label: c.label || null,
      credentials: this.secrets.seal(c.apiKey, aad.integration(orgId, id)),
      credentialPreview: mask(c.apiKey),
      // A saved key starts clean; if it is refused too, the owners hear about it again.
      lastErrorCode: null,
      lastErrorAt: null,
      // The webhooks look an org up by the normalized number, so that is the only shape stored.
      phoneNumber: normalizePhone(c.fromNumber) || null,
      externalAccountId: c.assistantId || null,
      config: config as Prisma.InputJsonObject,
    };
  }

  private fromRow(row: Integration): TelnyxCreds {
    const config = (row.config ?? {}) as TelnyxConfig;
    let apiKey = '';
    try {
      apiKey = row.credentials ? this.secrets.open(row.credentials, aad.integration(row.orgId, row.id)) : '';
    } catch {
      apiKey = '';
    }
    return {
      label: row.label ?? '',
      apiKey,
      publicKey: config.publicKey ?? '',
      connectionId: config.connectionId ?? '',
      messagingProfileId: config.messagingProfileId ?? '',
      fromNumber: row.phoneNumber ?? '',
      assistantId: config.assistantId ?? '',
      connectedAt: row.createdAt.toISOString(),
      keyRejected: row.lastErrorCode === KEY_REJECTED,
    };
  }
}

/** Said when a phone number is already connected to another office. Never names that office. */
export const NUMBER_TAKEN = 'This phone number is already connected to another RealtyVA office. Pick a different number, or disconnect it from the other office first.';

/** Backstop for two offices saving the same number at the same moment: the unique index answers with this, not a 500. */
function numberTaken(error: unknown): never {
  // Only the number's own index: the "one active account per office" index is a different fault.
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && /phone|number/i.test(JSON.stringify(error.meta ?? {}))) {
    throw new AppError('CONFLICT', NUMBER_TAKEN);
  }
  throw error;
}

function emptyCreds(): TelnyxCreds {
  return { label: '', apiKey: '', publicKey: '', connectionId: '', messagingProfileId: '', fromNumber: '', assistantId: '', connectedAt: null };
}

function pickCallControlApp(apps: { id?: string; active?: boolean; webhook_event_url?: string }[]): string {
  const pick = apps.find((a) => a.active && a.webhook_event_url) ?? apps.find((a) => a.active) ?? apps[0];
  return pick?.id ? String(pick.id) : '';
}
