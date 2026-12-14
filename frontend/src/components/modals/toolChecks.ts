import { phoneError, toE164 } from '../../lib/validation';
import { webUrlError } from '../../lib/webUrl';
import type { AssistantTool } from '../../utils/assistantApi';

/**
 * The checks the tool editor makes before a tool is saved, so a tool that
 * cannot work is caught on the page instead of on a live call.
 */

/** How long a webhook may take. Below half a second most servers cannot answer; past 30 seconds the caller sits in silence. */
export const TIMEOUT_MIN_MS = 500;
export const TIMEOUT_MAX_MS = 30_000;

/** The timeout as typed: whole milliseconds within the range. */
export function timeoutError(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter a timeout in milliseconds, e.g. 5000 for 5 seconds.';
  if (!/^\d+$/.test(value)) return 'The timeout must be a whole number of milliseconds, e.g. 5000.';
  const ms = Number(value);
  if (ms < TIMEOUT_MIN_MS || ms > TIMEOUT_MAX_MS) return 'The timeout must be from 500 to 30,000 milliseconds (half a second to 30 seconds).';
  return null;
}

const SIP = /^sip:[^\s@]+@[^\s@]+$/i;
const VARIABLE = /^\{\{\s*[\w.-]+\s*\}\}$/;

/** Where a transfer goes: a number with its country code, a SIP address, or a {{variable}} filled per call. */
export function transferTargetError(raw: string): string | null {
  const value = raw.trim();
  if (SIP.test(value) || VARIABLE.test(value)) return null;
  return phoneError(value, { label: 'Transfer number' });
}

/** A destination row nobody filled in, which is dropped rather than reported. */
const blankTarget = (t: { name: string; to: string }) => !t.name.trim() && !t.to.trim();

/** The first problem with the tool, or null when it can be saved. `timeoutText` is the timeout box as typed. */
export function toolProblem(tool: AssistantTool, timeoutText?: string): string | null {
  if (tool.type === 'webhook') {
    const w = tool.webhook;
    if (!w?.name?.trim()) return 'Give the tool a name. The agent uses it to decide when to call it.';
    if (!/^[a-zA-Z0-9_-]+$/.test(w.name.trim())) return 'The name may only contain letters, numbers, hyphens and underscores.';
    if (!w.description?.trim()) return 'Describe what the tool does. The agent reads this to decide when to use it.';
    const url = webUrlError(w.url ?? '', { label: 'The URL' });
    if (url) return url;
    const timeout = timeoutError(timeoutText ?? String(w.timeout_ms ?? ''));
    if (timeout) return timeout;
  }
  if (tool.type === 'transfer') {
    const targets = (tool.transfer?.targets ?? []).filter((t) => !blankTarget(t));
    if (targets.length === 0) return 'Add at least one number to transfer to.';
    for (const t of targets) {
      const problem = transferTargetError(t.to);
      if (problem) return t.name.trim() ? `${t.name.trim()}: ${problem}` : problem;
    }
  }
  return null;
}

/**
 * The tool as it is saved: blank destination rows dropped, numbers written
 * with their country code and no spaces (+15125550147), the URL trimmed.
 */
export function cleanTool(tool: AssistantTool): AssistantTool {
  if (tool.type === 'webhook' && tool.webhook) {
    return { ...tool, webhook: { ...tool.webhook, name: tool.webhook.name.trim(), url: tool.webhook.url.trim() } };
  }
  if (tool.type === 'transfer' && tool.transfer) {
    const targets = tool.transfer.targets
      .filter((t) => !blankTarget(t))
      .map((t) => ({ ...t, name: t.name.trim(), to: toE164(t.to) ?? t.to.trim() }));
    return { ...tool, transfer: { ...tool.transfer, targets } };
  }
  return tool;
}
