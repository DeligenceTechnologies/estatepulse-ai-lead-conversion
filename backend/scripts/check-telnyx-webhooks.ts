/**
 * Read-only check of where Telnyx sends each connected office's webhooks, and whether a failover URL
 * is set. It only reads (GET) the messaging profile and the Call Control application of every active
 * Telnyx account in the database DATABASE_URL points at. It changes nothing, places no call and sends
 * no text. API keys are never printed.
 *
 *   npx vite-node -c vitest.config.ts scripts/check-telnyx-webhooks.ts
 *   npx vite-node -c vitest.config.ts scripts/check-telnyx-webhooks.ts -- --org <organization id>
 *
 * Why it matters (docs/follow-up-production-readiness.md, "Webhook delivery"): Telnyx gives a text
 * webhook 10 seconds, tries the failover URL, repeats that once at once, then drops it. A failover on
 * the same server as the primary does not help while that server restarts.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { SecretBoxService } from '@/common/service/secret-box.service';
import { aad } from '@/common/utils/crypto';

const API = 'https://api.telnyx.com/v2';
const prisma = new PrismaClient();
const secrets = new SecretBoxService({ get: (k: string) => process.env[k] } as any);
const publicUrl = (process.env.PUBLIC_API_URL ?? '').replace(/\/+$/, '');
const onlyOrg = (() => {
  const i = process.argv.indexOf('--org');
  return i > 0 ? process.argv[i + 1] : undefined;
})();

const hostOf = (url: unknown): string | null => {
  if (typeof url !== 'string' || !url) return null;
  try {
    return new URL(url).host;
  } catch {
    return 'invalid';
  }
};

async function get(apiKey: string, path: string): Promise<Record<string, any> | string> {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' } });
  if (!res.ok) return `HTTP ${res.status}`;
  return ((await res.json()) as { data?: Record<string, any> }).data ?? {};
}

/** What is wrong with one primary/failover pair, as short findings. */
function findings(primary: unknown, failover: unknown, expectedPath: string): string[] {
  const out: string[] = [];
  if (!primary) out.push('no primary URL');
  else if (publicUrl && typeof primary === 'string' && !primary.startsWith(`${publicUrl}${expectedPath}`)) out.push(`primary is not ${publicUrl}${expectedPath}`);
  if (!failover) out.push('NO FAILOVER URL');
  else if (hostOf(failover) === hostOf(primary)) out.push('failover is on the same host as the primary: no help while that server restarts');
  return out;
}

async function main(): Promise<void> {
  const rows = await prisma.integration.findMany({
    where: { provider: 'telnyx', status: 'active', revokedAt: null, ...(onlyOrg ? { orgId: onlyOrg } : {}) },
    select: { id: true, orgId: true, label: true, phoneNumber: true, config: true, credentials: true, organization: { select: { name: true } } },
  });
  console.log(`Active Telnyx accounts: ${rows.length}. This server's public URL: ${publicUrl || '(PUBLIC_API_URL not set)'}\n`);
  const seen = new Map<string, string>();
  for (const row of rows) {
    const config = (row.config ?? {}) as { messagingProfileId?: string; connectionId?: string };
    let apiKey = '';
    try {
      apiKey = row.credentials ? secrets.open(row.credentials, aad.integration(row.orgId, row.id)) : '';
    } catch {
      apiKey = '';
    }
    console.log(`${row.organization.name} (${row.orgId}), number ${row.phoneNumber ?? '-'}`);
    if (!apiKey) {
      console.log('  key cannot be read here (another INTEGRATION_ENCRYPTION_KEY?)\n');
      continue;
    }
    // The same Telnyx account and profile shared by several offices is read once.
    const account = createHash('sha256').update(apiKey).digest('hex').slice(0, 8);
    const key = `${account}:${config.messagingProfileId}:${config.connectionId}`;
    if (seen.has(key)) {
      console.log(`  same Telnyx account, profile and app as ${seen.get(key)}\n`);
      continue;
    }
    seen.set(key, row.organization.name);
    console.log(`  Telnyx account ${account}`);
    if (config.messagingProfileId) {
      const p = await get(apiKey, `/messaging_profiles/${config.messagingProfileId}`);
      if (typeof p === 'string') console.log(`  messaging profile: ${p}`);
      else {
        console.log(`  messaging profile "${p.name}": webhook ${p.webhook_url ?? '-'} | failover ${p.webhook_failover_url ?? '-'} | api v${p.webhook_api_version ?? '?'}`);
        for (const f of findings(p.webhook_url, p.webhook_failover_url, '/webhooks/telnyx/messaging')) console.log(`    ! ${f}`);
      }
    } else console.log('  no messaging profile saved');
    if (config.connectionId) {
      const a = await get(apiKey, `/call_control_applications/${config.connectionId}`);
      if (typeof a === 'string') console.log(`  call control app: ${a}`);
      else {
        console.log(
          `  call control app "${a.application_name}": webhook ${a.webhook_event_url ?? '-'} | failover ${a.webhook_event_failover_url ?? '-'} | timeout ${a.webhook_timeout_secs != null ? `${a.webhook_timeout_secs}s` : 'Telnyx default'} | api v${a.webhook_api_version ?? '?'}`,
        );
        for (const f of findings(a.webhook_event_url, a.webhook_event_failover_url, '/webhooks/telnyx/voice')) console.log(`    ! ${f}`);
        console.log('    note: outbound AI calls set their own webhook_url per call; whether this failover applies to them is not stated by Telnyx');
      }
    } else console.log('  no Call Control application saved (found on first call)');
    console.log('');
  }
}

main()
  .catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
