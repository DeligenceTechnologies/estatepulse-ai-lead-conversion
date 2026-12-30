import { Logger } from '@nestjs/common';
import { AiKeyMode, AiUsageStatus } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AiUsageLogService, UsageEventInput } from '../byok/ai-usage-log.service';
import type { AiConnectionService, KeyRoute } from '../byok/ai-connection.service';
import { BUSY, OUT_OF_CREDIT, UNAVAILABLE, type ModelProvider, type ModelRequest, type ModelTurn } from '../providers/model-provider';
import { categorizeAiError, personalKeyMessage } from './ai-errors';
import type { CreditMeterService } from '@/billing/credits/credit-meter.service';
import type { AiPlatformService } from './ai-platform.service';
import { BUILT_IN_PRICES, costMicrosIn } from './pricing';

const DISABLED = () => new AppError('ASSISTANT_DISABLED', 'Ask RealtyVA is not available right now. Please contact support if this continues.', undefined, 503);

/** Error codes for a failure of the user's own key, by what went wrong. */
const PERSONAL_CODES: Record<string, string> = {
  invalid_key: 'AI_PERSONAL_KEY_INVALID',
  permission_denied: 'AI_PERSONAL_KEY_INVALID',
  model_not_found: 'AI_PERSONAL_KEY_INVALID',
  out_of_credit: 'AI_PERSONAL_KEY_OUT_OF_CREDIT',
  rate_limited: 'AI_PERSONAL_KEY_RATE_LIMITED',
  unavailable: 'AI_PERSONAL_KEY_PROVIDER_UNAVAILABLE',
};

/**
 * The model provider the assistant is given. Each request goes to:
 * - the organization's own key, provider and model when an owner chose PERSONAL_KEY (bring your own key), with
 *   no quiet fall back to RealtyVA's key when it is missing or refused;
 * - otherwise whichever provider, model and effort the admin console has set at that moment, so a change
 *   takes effect on the next message, no restart.
 * Every request with a user context is recorded (ai_usage_events) with the tokens the provider reported,
 * or as failed with what went wrong. Recording never fails the request. A request RealtyVA's key answered
 * also counts toward its message's credits (CreditMeterService); one on the organization's own key never does.
 */
export class RoutedModelProvider implements ModelProvider {
  private readonly logger = new Logger(RoutedModelProvider.name);
  private last: ModelProvider | null = null;

  constructor(
    private readonly platform: AiPlatformService,
    private readonly keys?: AiConnectionService,
    private readonly usageLog?: AiUsageLogService,
    private readonly meter?: CreditMeterService,
  ) {}

  get name(): ModelProvider['name'] {
    return this.last?.name ?? 'claude';
  }

  async complete(request: ModelRequest): Promise<ModelTurn> {
    const ctx = request.context;
    const route: KeyRoute = ctx && this.keys ? await this.keys.route(ctx.orgId) : { mode: 'APP_KEY' };
    const provider =
      route.mode === 'PERSONAL_KEY' ? await this.platform.personalProvider(route.provider, route.model, route.apiKey) : await this.platform.provider();
    if (!provider) throw DISABLED();
    this.last = provider;
    const mode = route.mode === 'PERSONAL_KEY' ? AiKeyMode.PERSONAL_KEY : AiKeyMode.APP_KEY;
    const model = route.mode === 'PERSONAL_KEY' ? route.model : (await this.platform.runtime()).model;

    let turn: ModelTurn;
    try {
      turn = await provider.complete(request);
    } catch (error) {
      const category = categorizeAiError(error);
      if (ctx) {
        await this.log({ orgId: ctx.orgId, userId: ctx.userId, provider: provider.name, model, feature: ctx.feature, mode, status: AiUsageStatus.FAILED, errorCategory: category });
      }
      if (route.mode !== 'PERSONAL_KEY' || category === 'cancelled' || request.signal.aborted) throw error;
      // The organization's own key: say what is wrong with it, in words people can act on, and remember a refusal.
      const message = personalKeyMessage(category, route.provider, route.model);
      if (ctx) await this.keys?.recordFailure(ctx.orgId, route.sealed, category, message);
      this.logger.warn(`own ${route.provider} key of organization ${ctx?.orgId} failed: ${category}`);
      throw new AppError(PERSONAL_CODES[category] ?? 'AI_PERSONAL_KEY_ERROR', message, undefined, 502);
    }

    if (ctx) {
      // RealtyVA's key: the request is costed, and that cost counts toward the message's credits. A price list
      // that cannot be read falls back to the built-in prices, so a request is never free by accident.
      const costMicros =
        mode === AiKeyMode.APP_KEY
          ? await this.platform.costMicros(turn.model, turn.usage).catch(() => costMicrosIn(BUILT_IN_PRICES, turn.model || model, turn.usage))
          : null;
      const chargeId = costMicros !== null && this.meter ? await this.meter.step({ orgId: ctx.orgId, userId: ctx.userId, feature: ctx.feature, costMicros }) : null;
      await this.log({
        orgId: ctx.orgId,
        userId: ctx.userId,
        provider: provider.name,
        model: turn.model || model,
        feature: ctx.feature,
        mode,
        status: AiUsageStatus.SUCCESS,
        usage: turn.usage,
        costMicros,
        chargeId,
      });
    }
    return { ...turn, keyMode: mode };
  }

  /** Records one request; a failure to record is logged and never reaches the answer. */
  private async log(event: UsageEventInput): Promise<void> {
    try {
      await this.usageLog?.record(event);
    } catch (error) {
      this.logger.error(`AI usage not recorded: ${(error as Error)?.message ?? String(error)}`);
    }
  }

  /**
   * A failure of RealtyVA's key, for the dock. Decided from the error itself rather than from the last
   * provider used, which another user's request (on another provider) may have changed meanwhile.
   */
  describe(error: unknown) {
    switch (categorizeAiError(error)) {
      case 'rate_limited':
        return BUSY;
      case 'out_of_credit':
        return OUT_OF_CREDIT;
      case 'unavailable':
        return UNAVAILABLE;
      default:
        return null;
    }
  }
}
