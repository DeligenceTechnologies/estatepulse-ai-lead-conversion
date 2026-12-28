import type { LeadPatch } from '../api/client';
import { ApiError, apiFetch, apiUpload } from '../lib/api';
import type { OutreachChoice, OutreachSummary } from './outreachApi';

/**
 * Lead import from an uploaded CSV / XLSX (owner only).
 *
 * The file is parsed on the server, which is the only judge of what it holds.
 * Preview and import both send the file: nothing is kept on the server between
 * the two, so a preview can never become leads without the owner's click.
 */

const BASE = '/integrations/file-import';

// --- column mapping -------------------------------------------------------------------

export type MappingTarget =
  | 'first_name'
  | 'last_name'
  | 'full_name'
  | 'phone'
  | 'email'
  | 'timezone'
  | 'location'
  | 'min_budget'
  | 'max_budget'
  | 'bedrooms'
  | 'motivation'
  | '__custom__';

export interface ColumnMapping {
  fieldKey: string;
  target: MappingTarget;
}

export interface PreviewLead {
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  normalized_phone: string | null;
  email: string | null;
  email_valid: boolean;
  location: string | null;
  min_budget: number | null;
  max_budget: number | null;
  bedrooms: number | null;
}

/** Where an imported row came from. Only uploaded files today. */
export type ImportKind = 'file_upload';

/** A switched-off feature answers 404: that is "off", not an error. */
export const isImportDisabled = (e: unknown): boolean => e instanceof ApiError && e.status === 404;

export interface FileImportLimits {
  maxBytes: number;
  maxRows: number;
  accept: string[];
}

export type RowIssue = 'NO_NAME' | 'NO_CONTACT' | 'PHONE_NO_COUNTRY_CODE' | 'DUPLICATE_IN_FILE' | 'NO_ROW_ID' | 'DUPLICATE_IN_SHEET';

export interface FilePreview {
  file: {
    name: string;
    size: number;
    kind: 'csv' | 'xlsx';
    rows: number;
    /** A workbook's worksheets (none for a CSV), and the one this preview read. */
    sheets: string[];
    sheet: string | null;
  };
  headers: { fieldKey: string; label: string; column: string; duplicate: boolean; samples: string[] }[];
  mapping: { columns: ColumnMapping[]; problems: { path: string; message: string }[] };
  counts: {
    total: number;
    blank: number;
    importable: number;
    withWarnings: number;
    errors: number;
    skipped: Partial<Record<RowIssue, number>>;
    possibleDuplicates: number;
    /** Rows whose phone or email is already a lead's: added to that lead's history, not imported as new leads. */
    alreadyLeads?: number;
    /** Rows with the same phone or email as an earlier row: added to the lead that row makes. */
    repeats?: number;
    optedOut: number;
  };
  errorSample: { row: number; code: RowIssue }[];
  /** Every row, each with its verdict. */
  rows: {
    rowNumber: number;
    issue: RowIssue | null;
    lead: PreviewLead | null;
    reviewReasons: string[];
    /** Its phone or email is already a lead's: importing adds to that lead instead of making a new one. */
    alreadyLead?: boolean;
    /** The earlier row with the same phone or email: this row is added to the lead that row makes. */
    sameAsRow?: number | null;
    /** The lead it is already, and what importing changes on it. Missing from an older server. */
    match?: (MatchLead & { by: 'phone' | 'email' }) | null;
    /** Leads it may already be: it becomes a new lead unless merged into one of these. */
    possibleMatches?: PossibleMatch[];
  }[];
}

/** Lead fields a file may replace when the person chooses the file's value. */
export type OverwritableField = 'firstName' | 'lastName' | 'phone' | 'email' | 'location' | 'minBudget' | 'maxBudget' | 'bedrooms' | 'motivation' | 'timezone';

/** One field of a matched lead: what it says, what the file says, and what importing does. */
export interface CompareField {
  field: OverwritableField;
  lead: string | null;
  file: string;
  /** fill: the lead has none, filled anyway. fixes: the lead's phone has no country code, replaced anyway. differs: a person chooses. */
  change: 'fill' | 'fixes' | 'differs';
}

export interface MatchLead {
  leadId: string;
  name: string;
  phone: string | null;
  email: string | null;
  compare: CompareField[];
}

export interface PossibleMatch extends MatchLead {
  /** phone: has this row's phone. email: has its email. other_code: the same number under another country code. */
  why: 'phone' | 'email' | 'other_code';
}

/** What to do with rows that are people already in your leads: one choice for the whole file. */
export type MatchRule = 'fill' | 'file' | 'new';

/** What the person chose in "Already in your leads", sent with the import. */
export interface MatchPlanInput {
  /** fill: keep the lead's values, fill blanks only. file: the file's value wins. new: add them as new leads. */
  rule: MatchRule;
}

export interface ImportBatch {
  id: string;
  kind: ImportKind;
  name: string;
  status: string | null;
  createdAt: string;
  completedAt: string | null;
  importedBy: { id: string; name: string } | null;
  file: { size: number | null; kind: string | null; sheet: string | null } | null;
  /** Uploaded files only; a sheet's runs are on its card. */
  rows: {
    total?: number;
    blank?: number;
    imported?: number;
    withWarnings?: number;
    skipped?: Partial<Record<RowIssue, number>>;
    possibleDuplicates?: number;
    /** Rows added to a lead that already had their phone or email, instead of becoming new leads. */
    attached?: number;
    /** Of those, rows that repeated an earlier row of the same file (added to the lead that row made). */
    repeated?: number;
    /** Of those, leads whose phone had no country code and that this file gave a dialable one. */
    phonesFixed?: number;
    /** Leads where the file's values replaced theirs, as chosen. */
    leadsUpdated?: number;
    /** Chosen phone or email changes not made: that number or address is another lead's. */
    keptTaken?: number;
    dncInherited?: number;
    /** "Only clean" imports: flagged rows that were not imported at all. */
    flaggedLeftOut?: number;
  } | null;
  errorSample: { row: number; code: RowIssue }[];
  review: { pending: number; approved: number; rejected: number };
  /** On an import: what happened to the rows approved as they landed. Null on a retry that imported nothing. */
  approval?: ApproveResult | null;
}

/** How far an upload has got, 0 to 1. */
export type Progress = (fraction: number) => void;

export const getFileImportLimits = (): Promise<FileImportLimits> => apiFetch<FileImportLimits>(`${BASE}/config`, { auth: true });

// One question per page load, however many screens ask; forgotten after a failure so the next one asks again.
let enabledOnce: Promise<boolean> | null = null;

/** These routes exist only where the server has FILE_IMPORT_ENABLED on; elsewhere every one answers 404. */
export const fileImportEnabled = (): Promise<boolean> =>
  (enabledOnce ??= getFileImportLimits().then(
    () => true,
    (e) => {
      enabledOnce = null;
      return !isImportDisabled(e);
    },
  ));

/** Import Review is open while file import is switched on. */
export const importReviewEnabled = fileImportEnabled;

function form(file: File, fields: Record<string, string | undefined>): FormData {
  const fd = new FormData();
  fd.append('file', file, file.name);
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, v);
  return fd;
}

/** `sheet` names the worksheet of a workbook; the first is read when it is null. */
export const previewFile = (
  file: File,
  columns: ColumnMapping[] | null,
  sheet: string | null,
  onProgress?: Progress,
): Promise<FilePreview> =>
  apiUpload<FilePreview>(
    `${BASE}/preview`,
    form(file, { mapping: columns ? JSON.stringify(columns) : undefined, sheet: sheet ?? undefined }),
    onProgress,
  );

/** `clientToken` names this upload: sending it again returns the same batch. */
export const importFile = (
  file: File,
  columns: ColumnMapping[],
  clientToken: string,
  sheet: string | null,
  /** Row numbers to approve as they are imported (the ticked ones); the rest wait in Import Review. */
  approveRows: number[] | null,
  /** Import only the rows without any flag; flagged rows are left out entirely. The ticked ones among them are approved. */
  onlyClean: boolean,
  onProgress?: Progress,
  /** How the rows approved on import launch (outreach scheduling on); without it they launch now. */
  outreach?: OutreachChoice,
  /** "Matches with your leads": file values that replace a lead's, possible duplicates merged. */
  matches?: MatchPlanInput,
): Promise<ImportBatch> =>
  apiUpload<ImportBatch>(
    `${BASE}/batches`,
    form(file, {
      mapping: JSON.stringify(columns),
      clientToken,
      sheet: sheet ?? undefined,
      approveRows: approveRows ? JSON.stringify(approveRows) : undefined,
      onlyClean: onlyClean ? '1' : undefined,
      outreach: outreach ? JSON.stringify(outreach) : undefined,
      matches: matches ? JSON.stringify(matches) : undefined,
    }),
    onProgress,
  );

export const importHistory = (): Promise<ImportBatch[]> =>
  apiFetch<{ imports: ImportBatch[] }>(`${BASE}/history`, { auth: true }).then((r) => r.imports);

/** Rejects the upload's pending rows, keeps its approved leads, and drops it from history. */
export const removeImport = (id: string): Promise<{ removed: true; rejected: number; approvedKept: number }> =>
  apiFetch<{ removed: true; rejected: number; approvedKept: number }>(`${BASE}/batches/${id}`, { method: 'DELETE', auth: true });

/** Why a chosen file cannot be sent, before any upload — the server checks again. */
export function fileProblem(file: { name: string; size: number }, limits: FileImportLimits): string | null {
  const ext = file.name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
  if (!limits.accept.includes(ext)) {
    return ext === '.xls'
      ? 'Old Excel (.xls) files are not supported. Save it as .xlsx or .csv first.'
      : `Choose a ${limits.accept.join(' or ')} file.`;
  }
  if (file.size === 0) return 'That file is empty.';
  if (file.size > limits.maxBytes) return `That file is ${formatBytes(file.size)}; the limit is ${formatBytes(limits.maxBytes)}.`;
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The sample file: the columns the import recognises on its own, with one example row.
 * Time Zone is optional (Eastern, Pacific or an IANA name such as America/Vancouver); without it the
 * lead's phone number decides their calling hours.
 */
export const TEMPLATE_CSV =
  'Full Name,Phone,Email,Time Zone,Location,Budget,Bedrooms,Notes\r\n' +
  'Jane Doe,+1 512-555-0101,jane@example.com,Central,Austin TX,"$300,000 - $450,000",3,Prefers mornings\r\n';

export function downloadTemplate(): void {
  const url = URL.createObjectURL(new Blob([TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'realtyva-leads-template.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// --- Import Review --------------------------------------------------------------------

/** Unused since a waiting lead is corrected with editReviewRow; kept for the `edit` field older servers send. */
export type EditableField = 'first_name' | 'last_name' | 'phone' | 'email' | 'timezone';

export interface ReviewItem {
  rowId: string;
  rowNumber: number;
  importedAt: string;
  /** Set once decided; shown on the Rejected tab. */
  reviewedAt: string | null;
  missing: boolean;
  /** The uploaded file the row came from. */
  source: { id: string; name: string; kind: ImportKind } | null;
  /** Always null: a waiting lead is corrected with editReviewRow. */
  edit: { via: 'sheet' | 'crm'; fields: EditableField[] } | null;
  lead: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phone: string | null;
    /** False when the number cannot be dialled — usually because it carries no country code. */
    phoneValid: boolean;
    email: string | null;
    /** False when the address cannot be used for matching or email outreach. */
    emailValid: boolean;
    /** The zone the import carried, or null: then it is worked out from the phone number. */
    timezone: string | null;
    location: string | null;
    timeline: string | null;
    minBudget: number | null;
    maxBudget: number | null;
    bedrooms: number | null;
    motivation: string | null;
    /** Columns the mapping kept as extra fields, by their own names. */
    customFields: Record<string, unknown>;
    dncStatus: boolean;
    reviewReasons: string[];
  } | null;
}

export interface ReviewPage {
  items: ReviewItem[];
  nextCursor: string | null;
  /** First page only. */
  total?: number;
}

export interface ApproveResult {
  approved: number;
  released: number;
  /** Save without calling: approved into Leads, nobody called (Leads → Saved only). */
  saved?: number;
  held: { rowId: string; leadId: string; reason: string }[];
  skipped: string[];
  /** Outreach scheduling on: the releasable leads joined this batch instead of being released at once. */
  outreach?: OutreachSummary;
}

export interface RejectResult {
  rejected: number;
  skipped: string[];
}

export const reviewQueue = (q: {
  state?: 'pending' | 'rejected';
  /** One uploaded file; all of them when absent. */
  sourceId?: string;
  cursor?: string | null;
  limit?: number;
}): Promise<ReviewPage> => {
  const p = new URLSearchParams({ limit: String(q.limit ?? 50), state: q.state ?? 'pending' });
  if (q.sourceId) p.set('sourceId', q.sourceId);
  if (q.cursor) p.set('cursor', q.cursor);
  return apiFetch<ReviewPage>(`${BASE}/review?${p.toString()}`, { auth: true });
};

/** `outreach` is how they launch (only with outreach scheduling on); without it they launch now. */
export const approveRows = (rowIds: string[], outreach?: OutreachChoice): Promise<ApproveResult> =>
  apiFetch<ApproveResult>(`${BASE}/review/approve`, { method: 'POST', auth: true, body: outreach ? { rowIds, outreach } : { rowIds } });

/** What correcting a waiting lead answers: the row as it is now (its warnings refreshed), and what changed. */
export interface ReviewEditResult {
  item: ReviewItem;
  changed: string[];
  /** The new phone or email belongs to someone who opted out: the lead is now do-not-contact. */
  becameDoNotContact: boolean;
}

/** Corrects a lead that waits in Import Review: only the fields sent change, null clears one. Saving never approves. */
export const editReviewRow = (rowId: string, patch: LeadPatch): Promise<ReviewEditResult> =>
  apiFetch<ReviewEditResult>(`${BASE}/review/${rowId}`, { method: 'PATCH', auth: true, body: patch });

export const rejectRows = (rowIds: string[]): Promise<RejectResult> =>
  apiFetch<RejectResult>(`${BASE}/review/reject`, { method: 'POST', auth: true, body: { rowIds } });
