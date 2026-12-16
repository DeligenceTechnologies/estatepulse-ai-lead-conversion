import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '@/common/errors/app-error';
import { TELNYX_API } from '@/telnyx/telnyx-api';

/** Below this the demo stops soon: a call costs a few cents a minute, and Telnyx refuses calls at $0. */
export const LOW_BALANCE = 5;

interface TelnyxEnvelope<T> {
  data?: T;
  errors?: { code?: string; title?: string; detail?: string }[];
}

const money = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * RealtyVA's own Telnyx account (DEMO_TELNYX_API_KEY, the homepage "Call me now" demo): which
 * account it is, its numbers, balance and auto-recharge. Read only: funds are
 * added in the Telnyx portal. Customers' own Telnyx accounts are never touched here.
 */
@Injectable()
export class AdminTelnyxService {
  private readonly logger = new Logger(AdminTelnyxService.name);
  constructor(private readonly config: ConfigService) {}

  private key(): string | null {
    return this.config.get<string>('DEMO_TELNYX_API_KEY')?.trim() || null;
  }

  private async call<T>(path: string, timeoutMs = 10_000): Promise<T> {
    const key = this.key();
    if (!key) throw new AppError('TELNYX_NOT_SET', 'DEMO_TELNYX_API_KEY is not set on the server.', undefined, HttpStatus.SERVICE_UNAVAILABLE);
    let res: Response;
    try {
      res = await fetch(`${TELNYX_API}/${path}`, {
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new AppError('TELNYX_UNREACHABLE', `Could not reach Telnyx: ${(error as Error).message}`, undefined, HttpStatus.BAD_GATEWAY);
    }
    const json = (await res.json().catch(() => ({}))) as TelnyxEnvelope<T>;
    if (!res.ok) {
      const e = json.errors?.[0];
      const why = e?.detail || e?.title || `Telnyx answered ${res.status}`;
      if (res.status === 401) throw new AppError('TELNYX_KEY_REJECTED', 'Telnyx refused DEMO_TELNYX_API_KEY. Check the key.', undefined, HttpStatus.BAD_GATEWAY);
      throw new AppError('TELNYX_ERROR', why, undefined, res.status === 422 || res.status === 400 ? HttpStatus.UNPROCESSABLE_ENTITY : HttpStatus.BAD_GATEWAY);
    }
    return json.data as T;
  }

  /** Never throws: each part that cannot be read comes back null, with the reason in `errors`. */
  async account() {
    const configured = !!this.key();
    const fromNumber = this.config.get<string>('DEMO_TELNYX_FROM_NUMBER')?.replace(/[^\d+]/g, '') || null;
    if (!configured)
      return {
        configured,
        checkedAt: new Date().toISOString(),
        email: null,
        keyEnding: null,
        fromNumber,
        numbers: [],
        balance: null,
        autoRecharge: null,
        lowBalance: LOW_BALANCE,
        errors: ['DEMO_TELNYX_API_KEY is not set on the server.'],
      };

    const errors: string[] = [];
    const safe = async <T>(label: string, run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (error) {
        this.logger.warn(`Telnyx ${label} unavailable: ${(error as Error).message}`);
        errors.push(`${label}: ${(error as Error).message}`);
        return null;
      }
    };
    const [who, bal, prefs, nums] = await Promise.all([
      safe('Account', () => this.call<{ org_email?: string; user_email?: string }>('whoami')),
      safe('Balance', () => this.call<Record<string, string>>('balance')),
      safe('Auto recharge', () => this.call<Record<string, unknown>>('payment/auto_recharge_prefs')),
      safe('Numbers', () => this.call<{ phone_number: string; status: string; connection_name: string | null; messaging_profile_name?: string | null }[]>('phone_numbers?page[size]=50')),
    ]);

    const key = this.key()!;
    return {
      configured,
      checkedAt: new Date().toISOString(),
      email: who?.org_email || who?.user_email || null,
      keyEnding: key.slice(-4),
      fromNumber,
      numbers: (nums ?? []).map((n) => ({
        number: n.phone_number,
        status: n.status,
        connection: n.connection_name || null,
        demo: !!fromNumber && n.phone_number === fromNumber,
      })),
      balance:
        bal && money(bal.balance) !== null
          ? {
              balance: money(bal.balance)!,
              available: money(bal.available_credit),
              creditLimit: money(bal.credit_limit),
              pending: money(bal.pending),
              currency: bal.currency || 'USD',
            }
          : null,
      autoRecharge: prefs
        ? {
            enabled: prefs.enabled === true,
            threshold: money(prefs.threshold_amount) ?? 0,
            amount: money(prefs.recharge_amount) ?? 0,
            method: typeof prefs.preference === 'string' ? prefs.preference : null,
          }
        : null,
      lowBalance: LOW_BALANCE,
      errors,
    };
  }
}
