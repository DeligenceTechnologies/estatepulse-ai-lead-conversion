/**
 * The browser's copy of account data (leads, their texts and calls, meetings, the activity log),
 * kept so the app shows something before the server answers. It is removed whenever a session
 * ends, so the next person on a shared computer cannot read it. Preferences such as the theme,
 * page sizes and the sidebar stay.
 */
export const ACCOUNT_CACHE_KEYS = [
  'ep_leads',
  'ep_conversations',
  'ep_calls',
  'ep_appointments',
  'ep_audit_logs',
  'ep_org_settings',
  'ep_agents',
  'ep_sequences',
  'ep_integrations',
] as const;

export const clearAccountCache = (): void => {
  for (const key of ACCOUNT_CACHE_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* storage off: nothing was kept */
    }
  }
};
