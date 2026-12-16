import {apiFetch} from './api';

/** GET /api/admin/settings: what the server runs with, read from its .env. Read-only, never a secret. */
export interface PlatformSettings {
  environment: {env: string; appUrl: string | null; adminUrl: string | null; apiUrl: string | null; supportEmail: string | null; node: string};
  switches: {key: string; label: string; purpose: string; on: boolean; set: boolean}[];
  services: {key: string; label: string; provider: string; on: boolean; detail: string}[];
  sessions: {accessMinutes: number; sessionHours: number; keepSignedInDays: number; passwordMinLength: number; secureCookies: boolean};
}

export const settingsApi = {
  /** Signs this browser out too: the server clears the session cookie. */
  changePassword: (input: {oldPassword: string; newPassword: string; confirmPassword: string}) => apiFetch<{success: true}>('/auth/change-password', {method: 'POST', body: JSON.stringify(input)}),
  signOutEverywhere: () => apiFetch<{success: true}>('/auth/logout-all', {method: 'POST'}),
};
