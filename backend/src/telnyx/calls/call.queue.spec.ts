import { describe, expect, it, vi } from 'vitest';
import { CallQueue } from './call.queue';

const queueWith = (state: string | null) =>
  new CallQueue({ getJob: vi.fn(async () => (state === null ? undefined : { getState: async () => state })) } as any);

describe('CallQueue.isPending', () => {
  it('a job still to run (waiting, delayed or running) is pending', async () => {
    for (const state of ['waiting', 'delayed', 'active', 'prioritized']) expect(await queueWith(state).isPending('call-1')).toBe(true);
  });

  it('a finished, failed or unknown job is not', async () => {
    for (const state of ['completed', 'failed', 'unknown']) expect(await queueWith(state).isPending('call-1')).toBe(false);
    expect(await queueWith(null).isPending('call-1')).toBe(false);
  });

  it('Redis that does not answer is an error, not a wait for ever', async () => {
    vi.useFakeTimers();
    try {
      const q = new CallQueue({ getJob: vi.fn(() => new Promise(() => undefined)) } as any);
      const pending = q.isPending('call-1');
      const check = expect(pending).rejects.toThrow('The call queue is unavailable');
      await vi.advanceTimersByTimeAsync(5_000);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });
});
