import { describe, expect, it, vi } from 'vitest';
import { guardNavigator, targetPath } from './navigationGuard';

const settle = () => new Promise((r) => setTimeout(r, 0));

const fakeNavigator = () => {
  const calls: Array<[string, unknown[]]> = [];
  const nav = {
    push: (...args: unknown[]) => void calls.push(['push', args]),
    replace: (...args: unknown[]) => void calls.push(['replace', args]),
  };
  return { nav, calls, original: { push: nav.push, replace: nav.replace } };
};

describe('targetPath', () => {
  it('reads the path from a string or a path object', () => {
    expect(targetPath('/login?next=1')).toBe('/login');
    expect(targetPath('/settings#x')).toBe('/settings');
    expect(targetPath({ pathname: '/roles', search: '?a=1' })).toBe('/roles');
  });

  it('gives undefined for a search-only move', () => {
    expect(targetPath('?tab=telnyx')).toBeUndefined();
    expect(targetPath({ search: '?tab=telnyx' })).toBeUndefined();
  });
});

describe('guardNavigator', () => {
  it('goes ahead only when the person agrees', async () => {
    const { nav, calls } = fakeNavigator();
    const ask = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    guardNavigator(nav, ask);

    nav.push('/leads');
    await settle();
    expect(calls).toEqual([]);

    nav.replace('/leads', undefined, { replace: true });
    await settle();
    expect(calls).toEqual([['replace', ['/leads', undefined, { replace: true }]]]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('asks once while a question is open', async () => {
    const { nav } = fakeNavigator();
    const ask = vi.fn(() => new Promise<boolean>(() => undefined));
    guardNavigator(nav, ask);
    nav.push('/a');
    nav.push('/b');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('lets skipped moves straight through', () => {
    const { nav, calls } = fakeNavigator();
    const ask = vi.fn(() => Promise.resolve(false));
    guardNavigator(nav, ask, (to) => to === '/login');
    nav.replace('/login');
    expect(calls).toEqual([['replace', ['/login']]]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('stays sound when two guards come off in either order', async () => {
    const { nav, calls, original } = fakeNavigator();
    const first = vi.fn(() => Promise.resolve(false));
    const second = vi.fn(() => Promise.resolve(false));
    const offFirst = guardNavigator(nav, first);
    const offSecond = guardNavigator(nav, second);

    nav.push('/a');
    await settle();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    offFirst();
    nav.push('/b');
    await settle();
    expect(second).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([]);

    offSecond();
    expect(nav.push).toBe(original.push);
    nav.push('/c');
    expect(calls).toEqual([['push', ['/c']]]);
  });

  it('puts the navigator back as it was', () => {
    const { nav, original } = fakeNavigator();
    const restore = guardNavigator(nav, () => Promise.resolve(true));
    expect(nav.push).not.toBe(original.push);
    restore();
    expect(nav.push).toBe(original.push);
    expect(nav.replace).toBe(original.replace);
  });
});
