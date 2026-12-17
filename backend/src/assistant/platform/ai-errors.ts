import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { AiProvider } from './ai-keys';

/** What went wrong with a request to an AI provider, in a form that is safe to store and to show. */
export type AiErrorCategory =
  | 'invalid_key'
  | 'permission_denied'
  | 'model_not_found'
  | 'rate_limited'
  | 'out_of_credit'
  | 'unavailable'
  | 'cancelled'
  | 'bad_request'
  | 'provider_error';

export const AI_ERROR_CATEGORIES: readonly AiErrorCategory[] = [
  'invalid_key',
  'permission_denied',
  'model_not_found',
  'rate_limited',
  'out_of_credit',
  'unavailable',
  'cancelled',
  'bad_request',
  'provider_error',
];

/** A failure that is about the key or the model chosen for it: the user has to change something, waiting does not help. */
export const KEY_PROBLEMS: ReadonlySet<AiErrorCategory> = new Set(['invalid_key', 'permission_denied', 'model_not_found']);

export const PROVIDER_LABEL: Record<AiProvider, string> = { claude: 'Anthropic', openai: 'OpenAI' };

/** Sorts an error from either SDK (or an abort) into a category. Never reads anything the key could be in. */
export function categorizeAiError(error: unknown): AiErrorCategory {
  if (error instanceof Anthropic.APIUserAbortError || error instanceof OpenAI.APIUserAbortError) return 'cancelled';
  if ((error as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
  if (error instanceof Anthropic.AuthenticationError || error instanceof OpenAI.AuthenticationError) return 'invalid_key';
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof OpenAI.PermissionDeniedError) return 'permission_denied';
  if (error instanceof Anthropic.NotFoundError || error instanceof OpenAI.NotFoundError) return 'model_not_found';
  // OpenAI answers 429 both for "too many requests" and for "no credit left"; only the first passes with time.
  if (error instanceof OpenAI.RateLimitError) return error.code === 'insufficient_quota' ? 'out_of_credit' : 'rate_limited';
  if (error instanceof Anthropic.RateLimitError) return 'rate_limited';
  // Anthropic answers 400 "Your credit balance is too low" when the account has no credit left.
  if (error instanceof Anthropic.BadRequestError) return /credit balance/i.test(error.message) ? 'out_of_credit' : 'bad_request';
  if (error instanceof OpenAI.BadRequestError) return 'bad_request';
  if (error instanceof Anthropic.APIConnectionError || error instanceof OpenAI.APIConnectionError) return 'unavailable';
  if ((error instanceof Anthropic.APIError || error instanceof OpenAI.APIError) && (error.status ?? 0) >= 500) return 'unavailable';
  return 'provider_error';
}

/** Takes anything that looks like an API key out of a provider's message before it is stored or shown. */
export const redactSecrets = (text: string): string => text.replace(/\b(sk|rk|pk)-[A-Za-z0-9_*\-.]{6,}/g, '[redacted key]');

/**
 * What to tell people about a failure of the organization's own key, by category. `member`: anyone in the organization,
 * mid-chat ("your organization's key… an owner can…"). `owner`: the owner testing it in Settings ("this key").
 * Says what to do next; never includes the provider's raw message, which can quote part of the key.
 */
export function personalKeyMessage(category: AiErrorCategory, provider: AiProvider, model: string, audience: 'member' | 'owner' = 'member'): string {
  const name = PROVIDER_LABEL[provider];
  const key = audience === 'owner' ? 'this API key' : "your organization's API key";
  const Key = audience === 'owner' ? 'This API key' : "Your organization's API key";
  const fix = audience === 'owner' ? '' : ' An owner can update it in Settings › AI Connection.';
  switch (category) {
    case 'invalid_key':
      return `${name} rejected ${key}. It may be wrong, revoked or expired.${fix}`;
    case 'permission_denied':
      return `${Key} is not allowed to use ${model}. Pick another model or check the key's permissions with ${name}.${fix}`;
    case 'model_not_found':
      return `${name} has no model called "${model}" for ${key}. Pick another model.${fix}`;
    case 'rate_limited':
      return `${name} is rate limiting ${key} right now. Wait a minute and try again.`;
    case 'out_of_credit':
      return `The ${name} account behind ${key} has run out of credit. Add credit with ${name}, or switch back to RealtyVA's AI.${fix}`;
    case 'unavailable':
      return `Couldn't reach ${name} just now. Try again shortly.`;
    case 'cancelled':
      return 'The request was stopped.';
    case 'bad_request':
      return `${name} could not process the request with ${key} and its model. Try another model.${fix}`;
    default:
      return `${name} returned an error for ${key}. Try again, or test the key in Settings › AI Connection.`;
  }
}
