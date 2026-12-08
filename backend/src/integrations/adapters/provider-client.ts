import type { NangoService } from '../nango/nango.service';

type Params = Record<string, string | number | string[] | number[]>;
/** Extra request headers a provider asks every integration to send (never a credential: Nango adds those). */
type Headers = Record<string, string>;

/**
 * One connection's provider API, through Nango's proxy. Nango adds and
 * refreshes the credentials; this process never sees a token. Nango also
 * retries 429s and 5xx with backoff (`retries`), honouring the provider's
 * rate-limit headers, before a NangoError reaches the adapter.
 */
export class ProviderClient {
  constructor(
    private readonly nango: NangoService,
    readonly providerConfigKey: string,
    readonly nangoConnectionId: string,
  ) {}

  /**
   * `baseUrlOverride` calls another host of the same provider with the same
   * grant (Google's userinfo for a Sheets connection). Never a host of another provider.
   */
  get<T>(endpoint: string, params?: Params, opts: { baseUrlOverride?: string; headers?: Headers } = {}): Promise<T> {
    return this.nango.proxy<T>({
      method: 'GET',
      endpoint,
      providerConfigKey: this.providerConfigKey,
      connectionId: this.nangoConnectionId,
      ...(params ? { params } : {}),
      ...(opts.baseUrlOverride ? { baseUrlOverride: opts.baseUrlOverride } : {}),
      ...(opts.headers ? { headers: opts.headers } : {}),
      retries: 3,
    });
  }

  /** A full-record update (Follow Up Boss). Idempotent like PATCH, so retried. */
  put<T>(endpoint: string, data: unknown, headers?: Headers, params?: Params): Promise<T> {
    return this.nango.proxy<T>({
      method: 'PUT',
      endpoint,
      providerConfigKey: this.providerConfigKey,
      connectionId: this.nangoConnectionId,
      data,
      ...(headers ? { headers } : {}),
      ...(params ? { params } : {}),
      retries: 3,
    });
  }

  patch<T>(endpoint: string, data: unknown): Promise<T> {
    return this.nango.proxy<T>({
      method: 'PATCH',
      endpoint,
      providerConfigKey: this.providerConfigKey,
      connectionId: this.nangoConnectionId,
      data,
      // A PATCH sets fields to given values, so repeating it after a lost response is safe.
      retries: 3,
    });
  }

  /** Removes a record. Deleting twice ends the same way (the second answers 404), so retried. */
  delete<T>(endpoint: string, params?: Params): Promise<T> {
    return this.nango.proxy<T>({
      method: 'DELETE',
      endpoint,
      providerConfigKey: this.providerConfigKey,
      connectionId: this.nangoConnectionId,
      ...(params ? { params } : {}),
      retries: 3,
    });
  }

  /**
   * `retries: 0` for a create that must not run twice (a retried POST after a
   * lost response would add a second row); the caller's queue retries instead.
   */
  post<T>(endpoint: string, data: unknown, opts: { retries?: number; params?: Params } = {}): Promise<T> {
    return this.nango.proxy<T>({
      method: 'POST',
      endpoint,
      providerConfigKey: this.providerConfigKey,
      connectionId: this.nangoConnectionId,
      data,
      ...(opts.params ? { params: opts.params } : {}),
      retries: opts.retries ?? 3,
    });
  }
}
