/** '+1 (202) 555-0123' → '+12025550123'. A number without a + is assumed to carry its country code. */
export function normalizePhone(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (!digits) return '';
  return s.startsWith('+') ? `+${digits}` : `+${digits.replace(/^0+/, '')}`;
}

/** For logs: '+12025550123' → '…0123'. A lead's full number never goes in a log line. */
export function phoneHint(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits ? `…${digits.slice(-4)}` : '(none)';
}
