import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { describe, expect, it } from 'vitest';
import { ClaudeProvider } from './claude.provider';
import { BUSY, OUT_OF_CREDIT, UNAVAILABLE } from './model-provider';
import { OpenAIProvider } from './openai.provider';

const headers = new Headers();

describe('what the user is told when the AI service refuses', () => {
  const openai = new OpenAIProvider('sk-test', 'gpt-test');
  const claude = new ClaudeProvider('sk-test', 'claude-test');

  it('OpenAI: too many requests is "busy, try in a minute"', () => {
    const e = new OpenAI.RateLimitError(429, { message: 'Rate limit reached', code: 'rate_limit_exceeded' }, 'Rate limit reached', headers);
    expect(openai.describe(e)).toEqual(BUSY);
  });

  it('OpenAI: no credit left is said plainly, since waiting will not fix it', () => {
    const e = new OpenAI.RateLimitError(429, { message: 'You exceeded your current quota', code: 'insufficient_quota' }, 'You exceeded your current quota', headers);
    expect(openai.describe(e)).toEqual(OUT_OF_CREDIT);
    expect(OUT_OF_CREDIT.message).toMatch(/on our side/);
    expect(OUT_OF_CREDIT.message).not.toMatch(/owner|top it up/);
  });

  it('OpenAI: a server error or a dropped connection is "unavailable"', () => {
    expect(openai.describe(new OpenAI.InternalServerError(500, {}, 'boom', headers))).toEqual(UNAVAILABLE);
  });

  it('Claude: a too-low credit balance is out of credit; a rate limit is busy', () => {
    const credit = new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }, 'Your credit balance is too low to access the Anthropic API.', headers);
    expect(claude.describe(credit)).toEqual(OUT_OF_CREDIT);
    expect(claude.describe(new Anthropic.RateLimitError(429, {}, 'slow down', headers))).toEqual(BUSY);
  });
});
