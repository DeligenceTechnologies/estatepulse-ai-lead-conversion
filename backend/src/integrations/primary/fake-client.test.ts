import type { AdapterContext } from '../adapters/adapter.interface';

/** One HTTP call a primary target made, as a test sees it. */
export interface Call {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  endpoint: string;
  body?: unknown;
  params?: unknown;
}

/**
 * A ProviderClient stand-in for tests: records every call and answers with
 * `answer(call)` (throw from it to simulate a provider refusal). Test-only:
 * the .test.ts name keeps it out of the build and out of vitest's *.spec.ts runs.
 */
export function fakeContext(answer: (call: Call) => unknown): { ctx: AdapterContext; calls: Call[] } {
  const calls: Call[] = [];
  const run = async (call: Call) => {
    calls.push(call);
    return answer(call);
  };
  const client = {
    get: (endpoint: string, params?: unknown) => run({ method: 'GET', endpoint, params }),
    post: (endpoint: string, body: unknown, opts?: { params?: unknown }) => run({ method: 'POST', endpoint, body, params: opts?.params }),
    put: (endpoint: string, body: unknown, _headers?: unknown, params?: unknown) => run({ method: 'PUT', endpoint, body, params }),
    patch: (endpoint: string, body: unknown) => run({ method: 'PATCH', endpoint, body }),
    delete: (endpoint: string, params?: unknown) => run({ method: 'DELETE', endpoint, params }),
  };
  return {
    calls,
    ctx: { connectionId: 'conn-1', orgId: 'org-1', settings: {}, actorId: null, client: client as unknown as AdapterContext['client'] },
  };
}
