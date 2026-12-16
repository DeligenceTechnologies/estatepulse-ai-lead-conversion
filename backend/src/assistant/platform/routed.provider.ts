import { AppError } from '@/common/errors/app-error';
import type { ModelProvider, ModelRequest, ModelTurn } from '../providers/model-provider';
import type { AiPlatformService } from './ai-platform.service';

/**
 * The model provider the assistant is given: each request goes to whichever provider, model and effort
 * the admin console has set at that moment, so a change takes effect on the next message, no restart.
 */
export class RoutedModelProvider implements ModelProvider {
  private last: ModelProvider | null = null;

  constructor(private readonly platform: AiPlatformService) {}

  get name(): ModelProvider['name'] {
    return this.last?.name ?? 'claude';
  }

  async complete(request: ModelRequest): Promise<ModelTurn> {
    const provider = await this.platform.provider();
    if (!provider) throw new AppError('ASSISTANT_DISABLED', 'Ask RealtyVA is not available right now. Please contact support if this continues.', undefined, 503);
    this.last = provider;
    return provider.complete(request);
  }

  describe(error: unknown) {
    return this.last?.describe(error) ?? null;
  }
}
