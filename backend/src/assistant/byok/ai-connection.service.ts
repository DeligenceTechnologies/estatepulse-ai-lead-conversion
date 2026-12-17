import { Injectable, Logger } from '@nestjs/common';
import { AiKeyMode, AiKeyStatus, type Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { PERMISSIONS } from '@/role/permissions';
import { KEY_PROBLEMS, PROVIDER_LABEL, personalKeyMessage, type AiErrorCategory } from '../platform/ai-errors';
import { keyHint, type AiProvider } from '../platform/ai-keys';
import { AI_PROVIDERS, AiPlatformService, type ModelChoice } from '../platform/ai-platform.service';
import { AiKeyVault } from './ai-key-vault';

/** Whose key answers one request, decided per request from the organization's connection. */
export type KeyRoute = { mode: 'APP_KEY' } | { mode: 'PERSONAL_KEY'; provider: AiProvider; model: string; apiKey: string; sealed: string };

export interface OrganizationKeyView {
  provider: AiProvider;
  providerLabel: string;
  /** The model it answers with: the one picked, else the platform's model for the provider. */
  model: string;
  /** The model the owner picked; null = the platform's. */
  modelPicked: string | null;
  /** "sk-ant-…x9Qa", for those who may manage the connection; null for everyone else. */
  hint: string | null;
  status: AiKeyStatus;
  statusMessage: string | null;
  lastValidatedAt: string | null;
  updatedAt: string;
}

export interface AiConnectionView {
  /** APP_KEY: RealtyVA's AI. PERSONAL_KEY: the organization's own key. */
  mode: AiKeyMode;
  /** The caller may change the connection (organization.update). */
  canManage: boolean;
  /** Own keys can be saved on this server (AI_KEY_ENCRYPTION_KEY is set). */
  personalKeysAvailable: boolean;
  organizationKey: OrganizationKeyView | null;
  providers: { id: AiProvider; label: string; defaultModel: string; models: ModelChoice[] }[];
  appKey: {
    /** RealtyVA's own key is set and the assistant is switched on: APP_KEY mode can answer. */
    available: boolean;
  };
  /** Application credits are not live yet; the screen shows a placeholder. */
  credits: { enabled: false };
}

export interface ConnectionResult {
  ok: boolean;
  status: AiKeyStatus;
  message: string;
  /** The provider's own name for the model, when it answered. */
  modelName: string | null;
  ms: number;
}

/** Key checks per organization in each window: each one calls the provider, so they are rationed (and a stolen key cannot be tried here in bulk). */
const CHECKS_PER_WINDOW = 10;
const CHECK_WINDOW_SECONDS = 15 * 60;
const REDIS_TIMEOUT_MS = 3_000;

const KEY_FORMAT: Record<AiProvider, RegExp> = {
  claude: /^sk-ant-[A-Za-z0-9_-]{16,}$/,
  openai: /^sk-(?!ant-)[A-Za-z0-9_-]{16,}$/,
};

const KEY_EXAMPLE: Record<AiProvider, string> = { claude: 'sk-ant-…', openai: 'sk-… or sk-proj-…' };

/** What a model id may look like (provider ids, with dates and versions). */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;

/**
 * The organization's AI connection for Ask RealtyVA (bring your own key). An owner chooses whose API key
 * answers everyone in the organization: RealtyVA's (APP_KEY, the default) or the organization's own (PERSONAL_KEY).
 * The own key is checked with its provider before it is saved, sealed at rest (AiKeyVault), shown only
 * as a hint to those who manage it, and opened only on the server for the organization's requests. Every
 * query is scoped to the caller's organization; no route names another organization.
 */
@Injectable()
export class AiConnectionService {
  private readonly logger = new Logger(AiConnectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: AiPlatformService,
    private readonly vault: AiKeyVault,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
  ) {}

  async view(auth: AuthContext): Promise<AiConnectionView> {
    const canManage = auth.permissions.includes(PERMISSIONS.ORGANIZATION_UPDATE);
    const [row, runtime, providers] = await Promise.all([
      this.find(auth.organizationId),
      this.platform.runtime(),
      Promise.all(
        AI_PROVIDERS.map(async (id) => ({ id, label: PROVIDER_LABEL[id], defaultModel: await this.platform.defaultModel(id), models: await this.platform.modelChoices(id) })),
      ),
    ]);
    let organizationKey: OrganizationKeyView | null = null;
    if (row?.encryptedKey && isProvider(row.provider)) {
      organizationKey = {
        provider: row.provider,
        providerLabel: PROVIDER_LABEL[row.provider],
        model: row.model ?? providers.find((p) => p.id === row.provider)!.defaultModel,
        modelPicked: row.model,
        hint: canManage ? row.keyHint : null,
        status: row.status,
        statusMessage: row.statusMessage,
        lastValidatedAt: row.lastValidatedAt?.toISOString() ?? null,
        updatedAt: row.updatedAt.toISOString(),
      };
    }
    return {
      mode: organizationKey ? (row?.mode ?? AiKeyMode.APP_KEY) : AiKeyMode.APP_KEY,
      canManage,
      personalKeysAvailable: this.vault.enabled,
      organizationKey,
      providers,
      appKey: { available: runtime.enabled },
      credits: { enabled: false },
    };
  }

  /**
   * Checks the key with the provider, then seals and saves it as the organization's, in place of any earlier
   * one. A key the provider refuses is not saved. When the provider cannot be reached the key is saved
   * unchecked (status ERROR) so it can be tested again later. `activate` switches the organization to it at once.
   */
  async saveKey(auth: AuthContext, input: { provider: AiProvider; apiKey: string; model?: string | null; activate?: boolean }): Promise<{ view: AiConnectionView; result: ConnectionResult }> {
    const orgId = auth.organizationId;
    const provider = input.provider;
    const apiKey = input.apiKey.trim();
    if (!KEY_FORMAT[provider].test(apiKey)) {
      throw new AppError('VALIDATION_ERROR', `That doesn't look like an ${PROVIDER_LABEL[provider]} API key. It should start with ${KEY_EXAMPLE[provider]}`);
    }
    const model = input.model?.trim() || null;
    if (model && !MODEL_ID.test(model)) throw new AppError('VALIDATION_ERROR', 'Pick a model from the list.');
    this.vault.assertEnabled();

    await this.rationChecks(orgId);
    const target = model ?? (await this.platform.defaultModel(provider));
    const probe = await this.platform.probeKey(provider, apiKey, target);
    if (!probe.ok && probe.category && KEY_PROBLEMS.has(probe.category)) {
      throw new AppError('AI_PERSONAL_KEY_INVALID', checkMessage(probe.category, provider, target), undefined, 422);
    }

    const result = connectionResult(provider, target, probe);
    const activate = Boolean(input.activate);
    const data = {
      provider,
      model,
      encryptedKey: this.vault.seal(apiKey, orgId, provider),
      keyHint: keyHint(apiKey),
      status: result.status,
      statusMessage: result.ok ? null : result.message,
      lastValidatedAt: new Date(),
      updatedBy: auth.userId,
      ...(activate ? { mode: AiKeyMode.PERSONAL_KEY } : {}),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationAiSetting.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
      await this.audit.record(this.auditEntry(auth, 'organization.ai_key_saved', { provider, model: target, status: result.status, activated: activate }), tx);
    });
    this.logger.log(`organization ${orgId} saved its own ${provider} key (${result.status}) by user ${auth.userId}`);
    return { view: await this.view(auth), result };
  }

  /** Checks the organization's saved key (and its model) with the provider again, and records the result. */
  async testConnection(auth: AuthContext): Promise<{ view: AiConnectionView; result: ConnectionResult }> {
    const orgId = auth.organizationId;
    const row = await this.requireKeyRow(orgId);
    await this.rationChecks(orgId);
    const provider = row.provider;
    const model = row.model ?? (await this.platform.defaultModel(provider));
    const probe = await this.platform.probeKey(provider, this.openKey(row.encryptedKey, orgId, provider), model);
    const result = connectionResult(provider, model, probe);
    // Only when the key is still the one checked: a key replaced meanwhile keeps its own result.
    await this.prisma.organizationAiSetting.updateMany({
      where: { orgId, encryptedKey: row.encryptedKey },
      data: { status: result.status, statusMessage: result.ok ? null : result.message, lastValidatedAt: new Date() },
    });
    return { view: await this.view(auth), result };
  }

  /** Changes the model the organization's key answers with, after checking the key may use it. Null = the platform's model. */
  async setModel(auth: AuthContext, model: string | null): Promise<{ view: AiConnectionView; result: ConnectionResult }> {
    const orgId = auth.organizationId;
    const row = await this.requireKeyRow(orgId);
    const picked = model?.trim() || null;
    if (picked && !MODEL_ID.test(picked)) throw new AppError('VALIDATION_ERROR', 'Pick a model from the list.');
    await this.rationChecks(orgId);
    const provider = row.provider;
    const target = picked ?? (await this.platform.defaultModel(provider));
    const probe = await this.platform.probeKey(provider, this.openKey(row.encryptedKey, orgId, provider), target);
    if (!probe.ok && probe.category && KEY_PROBLEMS.has(probe.category)) {
      throw new AppError('AI_PERSONAL_KEY_INVALID', checkMessage(probe.category, provider, target), undefined, 422);
    }
    const result = connectionResult(provider, target, probe);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.organizationAiSetting.updateMany({
        where: { orgId, encryptedKey: row.encryptedKey },
        data: { model: picked, status: result.status, statusMessage: result.ok ? null : result.message, lastValidatedAt: new Date(), updatedBy: auth.userId },
      });
      if (count === 0) throw new AppError('CONFLICT', 'The API key changed meanwhile. Reload and try again.');
      await this.audit.record(this.auditEntry(auth, 'organization.ai_model_changed', { provider, model: target }), tx);
    });
    return { view: await this.view(auth), result };
  }

  /** Deletes the organization's key; everyone goes back to RealtyVA's AI. */
  async removeKey(auth: AuthContext): Promise<AiConnectionView> {
    const orgId = auth.organizationId;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.organizationAiSetting.updateMany({
        where: { orgId },
        data: {
          mode: AiKeyMode.APP_KEY,
          provider: null,
          model: null,
          encryptedKey: null,
          keyHint: null,
          status: AiKeyStatus.UNTESTED,
          statusMessage: null,
          lastValidatedAt: null,
          updatedBy: auth.userId,
        },
      });
      if (count) await this.audit.record(this.auditEntry(auth, 'organization.ai_key_removed', {}), tx);
    });
    return this.view(auth);
  }

  /**
   * Switches the organization between RealtyVA's AI and its own key. Its own needs a saved key that its
   * provider has not refused; the check and the switch are one statement, so a key removed meanwhile
   * cannot be chosen.
   */
  async setMode(auth: AuthContext, mode: AiKeyMode): Promise<AiConnectionView> {
    const orgId = auth.organizationId;
    await this.prisma.$transaction(async (tx) => {
      if (mode === AiKeyMode.PERSONAL_KEY) {
        const { count } = await tx.organizationAiSetting.updateMany({
          where: { orgId, encryptedKey: { not: null }, status: { not: AiKeyStatus.INVALID } },
          data: { mode, updatedBy: auth.userId },
        });
        if (count === 0) {
          const row = await tx.organizationAiSetting.findFirst({ where: { orgId }, select: { encryptedKey: true, statusMessage: true } });
          throw row?.encryptedKey
            ? new AppError('AI_PERSONAL_KEY_INVALID', `The API key failed its last check${row.statusMessage ? `: ${row.statusMessage}` : '.'} Update or test it first.`, undefined, 409)
            : new AppError('AI_PERSONAL_KEY_MISSING', 'Connect an API key first, then switch to it.', undefined, 409);
        }
      } else {
        await tx.organizationAiSetting.updateMany({ where: { orgId }, data: { mode, updatedBy: auth.userId } });
      }
      await this.audit.record(this.auditEntry(auth, 'organization.ai_key_mode_changed', { mode }), tx);
    });
    return this.view(auth);
  }

  /**
   * Whose key answers the organization's next request. With the organization's own key chosen there is no quiet
   * fall back to RealtyVA's key: a missing, refused or unreadable key is an error people can act on.
   */
  async route(orgId: string): Promise<KeyRoute> {
    const row = await this.prisma.organizationAiSetting.findUnique({
      where: { orgId },
      select: { mode: true, provider: true, model: true, encryptedKey: true, status: true, statusMessage: true },
    });
    if (!row || row.mode !== AiKeyMode.PERSONAL_KEY) return { mode: 'APP_KEY' };
    if (!row.encryptedKey || !isProvider(row.provider)) {
      throw new AppError('AI_PERSONAL_KEY_MISSING', "Your organization chose its own API key, but none is connected. An owner can connect one in Settings › AI Connection.", undefined, 409);
    }
    if (row.status === AiKeyStatus.INVALID) {
      throw new AppError(
        'AI_PERSONAL_KEY_INVALID',
        `${row.statusMessage ?? `${PROVIDER_LABEL[row.provider]} refused your organization's API key.`}`,
        undefined,
        409,
      );
    }
    const apiKey = this.openKey(row.encryptedKey, orgId, row.provider);
    return { mode: 'PERSONAL_KEY', provider: row.provider, model: row.model ?? (await this.platform.defaultModel(row.provider)), apiKey, sealed: row.encryptedKey };
  }

  /** Cheap: whether the organization runs on its own key (its requests use none of RealtyVA's allowance). */
  async usesOwnKey(orgId: string): Promise<boolean> {
    const row = await this.prisma.organizationAiSetting.findUnique({ where: { orgId }, select: { mode: true, encryptedKey: true } });
    return row?.mode === AiKeyMode.PERSONAL_KEY && Boolean(row.encryptedKey);
  }

  /**
   * After a request with the organization's key failed: a refused key or model is marked INVALID (so the next
   * message says so before anything is sent), no credit marks it ERROR. Passing problems change nothing.
   * Never throws; only touches the row while it still holds the key that failed.
   */
  async recordFailure(orgId: string, sealed: string, category: AiErrorCategory, message: string): Promise<void> {
    const status = KEY_PROBLEMS.has(category) ? AiKeyStatus.INVALID : category === 'out_of_credit' ? AiKeyStatus.ERROR : null;
    if (!status) return;
    try {
      await this.prisma.organizationAiSetting.updateMany({
        where: { orgId, encryptedKey: sealed },
        data: { status, statusMessage: message.slice(0, 300), lastValidatedAt: new Date() },
      });
    } catch (error) {
      this.logger.warn(`could not record a key failure for organization ${orgId}: ${(error as Error)?.message ?? String(error)}`);
    }
  }

  private find(orgId: string) {
    return this.prisma.organizationAiSetting.findUnique({ where: { orgId } });
  }

  private async requireKeyRow(orgId: string): Promise<{ provider: AiProvider; model: string | null; encryptedKey: string }> {
    const row = await this.find(orgId);
    if (!row?.encryptedKey || !isProvider(row.provider)) throw new AppError('AI_PERSONAL_KEY_MISSING', 'Connect an API key first.', undefined, 404);
    return { provider: row.provider, model: row.model, encryptedKey: row.encryptedKey };
  }

  private openKey(sealed: string, orgId: string, provider: AiProvider): string {
    try {
      return this.vault.open(sealed, orgId, provider);
    } catch (error) {
      if (error instanceof AppError) throw error;
      // The encryption key was changed or the value tampered with. Never log the value.
      this.logger.error(`the ${provider} key of organization ${orgId} could not be decrypted`);
      throw new AppError('AI_PERSONAL_KEY_UNREADABLE', "Your organization's saved API key can no longer be read. An owner needs to connect it again.", undefined, 409);
    }
  }

  /** Counts one provider check against the organization's ration. When Redis cannot answer, checks wait rather than go unrationed. */
  private async rationChecks(orgId: string): Promise<void> {
    const key = `ai-key:checks:${orgId}`;
    let count: number;
    let timer: NodeJS.Timeout | undefined;
    try {
      count = await Promise.race([
        (async () => {
          const n = await this.redis.client.incr(key);
          if (n === 1) await this.redis.client.expire(key, CHECK_WINDOW_SECONDS);
          return n;
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`no answer in ${REDIS_TIMEOUT_MS} ms`)), REDIS_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      this.logger.warn(`Redis key-check ration failed: ${(error as Error)?.message ?? String(error)}`);
      throw new AppError('AI_KEY_CHECK_UNAVAILABLE', 'Key checks are briefly unavailable. Try again in a minute.', undefined, 503);
    } finally {
      clearTimeout(timer);
    }
    if (count > CHECKS_PER_WINDOW) {
      throw new AppError('RATE_LIMITED', 'Too many key checks. Wait a few minutes and try again.');
    }
  }

  private auditEntry(auth: AuthContext, action: string, payload: Record<string, unknown>) {
    return {
      orgId: auth.organizationId,
      actorType: 'user' as const,
      actorId: auth.userId,
      action,
      entityType: 'organization',
      entityId: auth.organizationId,
      payload: payload as Prisma.InputJsonObject,
    };
  }
}

const isProvider = (v: unknown): v is AiProvider => v === 'claude' || v === 'openai';

/** A check on the settings screen speaks to the owner directly ("this key"). */
const checkMessage = (category: AiErrorCategory, provider: AiProvider, model: string): string => personalKeyMessage(category, provider, model, 'owner');

function connectionResult(provider: AiProvider, model: string, probe: { ok: boolean; ms: number; displayName: string | null; category: AiErrorCategory | null }): ConnectionResult {
  if (probe.ok) {
    return { ok: true, status: AiKeyStatus.CONNECTED, message: `Connected to ${PROVIDER_LABEL[provider]}. The key can use ${probe.displayName ?? model}.`, modelName: probe.displayName, ms: probe.ms };
  }
  const category = probe.category ?? 'provider_error';
  return {
    ok: false,
    status: KEY_PROBLEMS.has(category) ? AiKeyStatus.INVALID : AiKeyStatus.ERROR,
    message: checkMessage(category, provider, model),
    modelName: null,
    ms: probe.ms,
  };
}
