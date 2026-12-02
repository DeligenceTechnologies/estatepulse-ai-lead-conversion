import type { Prisma } from '@prisma/client';

/**
 * Extra lead fields EstatePulse can send to a provider table, one way
 * (EstatePulse -> provider). Unlike the mapped fields they are never read
 * back: EstatePulse owns them (status, score, AI summary...). Pure: no HTTP.
 */

export type ExportKind = 'text' | 'longText' | 'select' | 'number' | 'dateTime' | 'checkbox' | 'url';
export type ExportValue = string | number | boolean | null;

export const EXPORT_LEAD_SELECT = {
  id: true,
  status: true,
  temperature: true,
  score: true,
  aiSummary: true,
  buyingIntent: true,
  financingStatus: true,
  lostReason: true,
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  dncStatus: true,
  lastContactAt: true,
  callbackAt: true,
  createdAt: true,
  leadSource: { select: { name: true } },
  assignedTo: { select: { firstName: true, lastName: true } },
} satisfies Prisma.LeadSelect;
export type ExportLead = Prisma.LeadGetPayload<{ select: typeof EXPORT_LEAD_SELECT }>;

interface ExportDef {
  key: string;
  label: string;
  kind: ExportKind;
  value: (lead: ExportLead, appUrl: string | null) => ExportValue;
}

/** "appointment_booked" -> "Appointment booked". */
const words = (v: string | null | undefined) => (v ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : null);
const text = (v: string | null | undefined, max = 255) => (v && v.trim() ? v.trim().slice(0, max) : null);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** What a lead with no lead source shows as its source. */
export const NO_SOURCE_LABEL = 'Manual / AI assistant';

export const LEAD_EXPORTS: readonly ExportDef[] = [
  { key: 'status', label: 'Lead status', kind: 'select', value: (l) => words(l.status) },
  { key: 'temperature', label: 'Temperature', kind: 'select', value: (l) => words(l.temperature) },
  { key: 'score', label: 'Lead score', kind: 'number', value: (l) => (l.score === null ? null : Number(l.score)) },
  { key: 'aiSummary', label: 'AI summary', kind: 'longText', value: (l) => text(l.aiSummary, 10_000) },
  { key: 'assignedTo', label: 'Assigned agent', kind: 'text', value: (l) => text(l.assignedTo ? `${l.assignedTo.firstName} ${l.assignedTo.lastName}` : null) },
  // No source = typed in on the Leads screen or created by the AI assistant (both go through ManualLeadService).
  { key: 'source', label: 'Lead source', kind: 'text', value: (l) => text(l.leadSource?.name) ?? NO_SOURCE_LABEL },
  { key: 'buyingIntent', label: 'Buying intent', kind: 'text', value: (l) => text(l.buyingIntent) },
  { key: 'financingStatus', label: 'Financing', kind: 'text', value: (l) => text(l.financingStatus) },
  { key: 'lastContactAt', label: 'Last contacted', kind: 'dateTime', value: (l) => iso(l.lastContactAt) },
  { key: 'callbackAt', label: 'Callback at', kind: 'dateTime', value: (l) => iso(l.callbackAt) },
  { key: 'createdAt', label: 'Added on', kind: 'dateTime', value: (l) => iso(l.createdAt) },
  { key: 'lostReason', label: 'Lost reason', kind: 'text', value: (l) => text(l.lostReason) },
  { key: 'dnc', label: 'Do not contact', kind: 'checkbox', value: (l) => l.dncStatus },
  { key: 'utmSource', label: 'UTM source', kind: 'text', value: (l) => text(l.utmSource) },
  { key: 'utmMedium', label: 'UTM medium', kind: 'text', value: (l) => text(l.utmMedium) },
  { key: 'utmCampaign', label: 'UTM campaign', kind: 'text', value: (l) => text(l.utmCampaign) },
  {
    key: 'link',
    label: 'EstatePulse link',
    kind: 'url',
    value: (l, appUrl) => (appUrl ? `${appUrl}/leads?lead=${encodeURIComponent(l.id)}` : null),
  },
];

const BY_KEY = new Map(LEAD_EXPORTS.map((d) => [d.key, d]));
export const exportDef = (key: string): ExportDef | undefined => BY_KEY.get(key);

/** A provider cell as plain text (select objects, single-item arrays...). */
function cellString(cell: unknown): string | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'string') return cell.trim() || null;
  if (typeof cell === 'number' || typeof cell === 'boolean') return String(cell);
  if (Array.isArray(cell)) return cell.length ? cellString(cell[0]) : null;
  if (typeof cell === 'object' && typeof (cell as { name?: unknown }).name === 'string') return (cell as { name: string }).name;
  return null;
}

const squashSpace = (v: string) => v.replace(/\s+/g, ' ').trim();

/** Whether the provider cell already shows `value`, so nothing needs writing. */
export function sameExport(kind: ExportKind, cell: unknown, value: ExportValue): boolean {
  if (kind === 'checkbox') return Boolean(cell) === Boolean(value);
  const current = cellString(cell);
  if (value === null || value === '') return current === null;
  if (current === null) return false;
  // Under half a unit is display rounding (a precision-0 currency column), not a change worth a write.
  if (kind === 'number') return Math.abs(Number(current) - Number(value)) < 0.5;
  if (kind === 'dateTime') return Math.abs(Date.parse(current) - Date.parse(String(value))) < 1_000;
  // Whitespace as the cell stores it (a single-line column folds line breaks; long text may add a trailing one).
  if (kind === 'longText') return squashSpace(current) === squashSpace(String(value));
  return squashSpace(current).slice(0, 1000) === squashSpace(String(value)).slice(0, 1000);
}
