import { describe, expect, it } from 'vitest';
import { launchBadge } from './LaunchCard';

const batch = (status: 'pending' | 'running' | 'completed' | 'cancelled', waiting: number) =>
  ({ status, progress: { waiting } }) as Parameters<typeof launchBadge>[0];

describe('launchBadge', () => {
  it('says Calling, not Finished, while a handed-over lead still waits', () => {
    expect(launchBadge(batch('completed', 3), false)[0]).toBe('Calling');
  });
  it('says In progress, not Finished, while a lead that was texted still has its call to come (QA M-5)', () => {
    expect(launchBadge({ status: 'completed', progress: { waiting: 0, inProgress: 1 } } as Parameters<typeof launchBadge>[0], false)[0]).toBe('In progress');
    expect(launchBadge({ status: 'completed', progress: { waiting: 0, inProgress: 0 } } as Parameters<typeof launchBadge>[0], false)[0]).toBe('Finished');
  });
  it('says Finished once nobody waits', () => {
    expect(launchBadge(batch('completed', 0), false)[0]).toBe('Finished');
  });
  it('names the phone number when nothing can call and leads wait', () => {
    expect(launchBadge(batch('completed', 2), true)[0]).toBe('Waiting for a phone number');
    expect(launchBadge(batch('running', 2), true)[0]).toBe('Waiting for a phone number');
  });
  it('keeps Scheduled and Canceled as they are', () => {
    expect(launchBadge(batch('pending', 5), true)[0]).toBe('Scheduled');
    expect(launchBadge(batch('cancelled', 5), true)[0]).toBe('Canceled');
  });
});
