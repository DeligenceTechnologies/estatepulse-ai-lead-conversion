import React, { useEffect, useState } from 'react';
import { AlertTriangle, Ban, PhoneOff, X } from 'lucide-react';
import { toast } from 'react-toastify';
import type { LeadPatch } from '../../api/client';
import { editReviewRow, type ImportKind, type ReviewItem } from '../../utils/fileImportApi';
import { emailError, nameError, phoneError } from '../../lib/validation';
import { PhoneInput } from '../common/PhoneInput';
import { SheetError, errorDetails, errorText, useConfirmClose } from '../common/SheetModal';
import { SourceBadge } from './ImportHistoryModal';
import { IconButton, Button } from '../common/Button';
import { formatDate } from '../../lib/datetime';

/** What a row's source is called when it is named in full. */
export const KIND_NAME: Record<ImportKind, string> = {
  file_upload: 'Uploaded file',
};

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** Field names an import kept as extra columns are shown as they were written, tidied a little. */
const prettify = (key: string): string => key.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

const show = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
};

const Row: React.FC<{ label: string; value: React.ReactNode; tone?: 'plain' | 'warn' }> = ({ label, value, tone = 'plain' }) => (
  <div className="flex items-start gap-3 px-3.5 py-2.5">
    <dt className="w-28 shrink-0 pt-0.5 text-2xs font-semibold uppercase tracking-wider text-slate-500">{label}</dt>
    <dd className={`min-w-0 flex-1 break-words ${tone === 'warn' ? 'text-amber-300' : 'text-slate-200'}`}>{value}</dd>
  </div>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="px-5 py-4">
    <h4 className="text-2xs font-semibold uppercase tracking-wider text-slate-500 mb-2">{title}</h4>
    <dl className="rounded-xl border border-slate-800 bg-slate-900/60 divide-y divide-slate-800/70 text-xs">{children}</dl>
  </div>
);

/** The backend stores budgets as Decimal(12, 2). */
const MAX_BUDGET = 9_999_999_999;

const EMPTY = { firstName: '', lastName: '', phone: '', email: '', location: '', timeline: '', minBudget: '', maxBudget: '', bedrooms: '', notes: '' };
type Form = typeof EMPTY;
type ContactField = 'firstName' | 'lastName' | 'phone' | 'email';

const formOf = (l: NonNullable<ReviewItem['lead']>): Form => ({
  firstName: l.firstName ?? '',
  lastName: l.lastName ?? '',
  phone: l.phone ?? '',
  email: l.email ?? '',
  location: l.location ?? '',
  timeline: l.timeline ?? '',
  minBudget: l.minBudget != null ? String(l.minBudget) : '',
  maxBudget: l.maxBudget != null ? String(l.maxBudget) : '',
  bedrooms: l.bedrooms != null ? String(l.bedrooms) : '',
  notes: l.motivation ?? '',
});

const text = (v: string): string | null => v.trim() || null;
const number = (v: string): number | null => {
  const n = Number(v.replace(/[,\s$]/g, ''));
  return v.trim() && Number.isFinite(n) ? Math.round(n) : null;
};
const notANumber = (v: string): boolean => Boolean(v.trim()) && number(v) === null;

/** Only what differs from the lead as shown; an emptied box is null, which clears it. */
function patchOf(before: Form, after: Form): LeadPatch {
  const patch: LeadPatch = {};
  for (const key of ['firstName', 'lastName', 'phone', 'email', 'location', 'timeline', 'notes'] as const) {
    if (text(before[key]) !== text(after[key])) Object.assign(patch, { [key]: text(after[key]) });
  }
  for (const key of ['minBudget', 'maxBudget', 'bedrooms'] as const) {
    if (number(before[key]) !== number(after[key])) patch[key] = number(after[key]);
  }
  return patch;
}

const inputClass =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-500';
const BAD = '!border-rose-500/70';

const Field: React.FC<{ id: string; label: string; required?: boolean; hint?: string; children: React.ReactNode }> = ({ id, label, required, hint, children }) => (
  <div>
    <label htmlFor={id} id={`${id}-label`} className="block text-xs text-slate-300 font-semibold mb-1">
      {label} {required && <span className="text-rose-400">*</span>}
    </label>
    {children}
    {hint && <p className="mt-1 text-2xs text-amber-300/90">{hint}</p>}
  </div>
);

const Group: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="px-5 py-4">
    <h4 className="text-2xs font-semibold uppercase tracking-wider text-slate-500 mb-2">{title}</h4>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
  </div>
);

/**
 * Everything one row brought in, in a panel sliding in from the right: the same panel the team
 * screen uses for a member. What is wrong is named here rather than left as an icon to hover.
 *
 * With `edit` (a waiting lead, and a person who may approve), the details are a form: Save corrects
 * the lead and closes the panel. The lead keeps waiting, with its warnings read again, and is
 * approved from the list as before. Without it (a rejected lead) the panel only shows.
 */
export const ReviewLeadDrawer: React.FC<{
  item: ReviewItem;
  warnings: string[];
  onClose: () => void;
  edit?: {
    /** The row as the server now has it. */
    onSaved: (item: ReviewItem) => void;
  };
}> = ({ item, warnings, onClose, edit }) => {
  const lead = item.lead;
  const kind: ImportKind = item.source?.kind ?? 'file_upload';
  const editable = Boolean(edit && lead);

  const [loaded] = useState<Form>(() => (lead ? formOf(lead) : EMPTY));
  const [form, setForm] = useState<Form>(loaded);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; details: string[] } | null>(null);
  const [badField, setBadField] = useState<ContactField | null>(null);

  const patch = patchOf(loaded, form);
  const changed = Object.keys(patch).length > 0;
  const dirty = editable && JSON.stringify(form) !== JSON.stringify(loaded);
  const close = useConfirmClose(dirty, onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !saving) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, saving]);

  const set = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (key === badField) setBadField(null);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  /**
   * The same name, email and phone checks as every form (lib/validation), on what was changed only:
   * a lead imported with a messy name can still have its phone fixed. The server checks again.
   */
  const invalid = (): string | null => {
    if (!form.firstName.trim()) return 'Enter a first name.';
    if (!form.phone.trim() && !form.email.trim()) return 'Keep a phone number or an email address.';
    const checks: [ContactField, string | null][] = [
      ['firstName', 'firstName' in patch ? nameError(form.firstName, { label: 'First name' }) : null],
      ['lastName', 'lastName' in patch ? nameError(form.lastName, { label: 'Last name', required: false }) : null],
      ['phone', 'phone' in patch ? phoneError(form.phone, { required: false }) : null],
      ['email', 'email' in patch ? emailError(form.email, { required: false }) : null],
    ];
    const found = checks.find(([, message]) => message);
    if (found) {
      setBadField(found[0]);
      document.getElementById(`rl-${found[0]}`)?.focus();
      return found[1];
    }
    if (notANumber(form.minBudget) || notANumber(form.maxBudget)) return 'Enter the budget as a number, e.g. 650000.';
    if (notANumber(form.bedrooms)) return 'Enter the bedrooms as a number.';
    const min = number(form.minBudget);
    const max = number(form.maxBudget);
    if ((min ?? 0) > MAX_BUDGET || (max ?? 0) > MAX_BUDGET) return 'Budget is too large. Enter the amount in full, e.g. 650000.';
    if (min !== null && max !== null && min > max) return 'Budget min cannot be more than budget max.';
    return null;
  };

  /** Saves what changed and closes; the lead keeps waiting in the list. */
  const save = async () => {
    if (!edit || !changed) return;
    const problem = invalid();
    if (problem) {
      setError({ message: problem, details: [] });
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await editReviewRow(item.rowId, patch);
      edit.onSaved(result.item);
      if (result.becameDoNotContact) {
        toast.warning('Saved. This phone or email asked not to be contacted before, so the lead is now do-not-contact and will not be called or texted.', {
          autoClose: 10000,
        });
      } else {
        toast.success('Saved. The lead still waits here until you approve it.');
      }
      onClose();
    } catch (err) {
      setError({ message: errorText(err), details: errorDetails(err) });
      setSaving(false);
    }
  };

  const name = [lead?.firstName, lead?.lastName].filter(Boolean).join(' ') || 'Unnamed lead';
  const extras = Object.entries(lead?.customFields ?? {});

  // Everything an owner should know before approving, once each. The lead's own warnings already
  // cover its data (a bad phone, a bad email, a do-not-contact note), so only what they cannot
  // say (no number at all) is worked out here.
  const problems: { icon: React.ReactNode; text: string }[] = [
    ...(lead && !lead.phone
      ? [{ icon: <PhoneOff className="w-3.5 h-3.5" />, text: 'No phone number — this lead cannot be called' }]
      : []),
    ...warnings.map((w) => ({ icon: lead?.dncStatus && w.includes('opted out') ? <Ban className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />, text: w })),
  ];
  // A number nobody can dial: said next to the phone box, where it is fixed.
  const phoneProblem = Boolean(lead?.phone) && !lead?.phoneValid;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-labelledby="review-lead-title">
      <div className="absolute inset-0 bg-scrim backdrop-blur-[2px] animate-fade-in" onClick={saving ? undefined : close} />

      <aside className="relative w-full sm:max-w-lg h-full bg-slate-900 border-l border-slate-800 shadow-2xl flex flex-col animate-slide-in-right">
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
          {/* Who the row is, and where it came from */}
          <div className="relative border-b border-slate-800 bg-slate-950/40">
            <IconButton onClick={close} disabled={saving} aria-label="Close" className="absolute top-3 right-3" icon={<X />} />

            <div className="px-5 pt-6 pb-5 pr-12">
              <h3 id="review-lead-title" className="text-lg font-bold text-white tracking-tight truncate">
                {name}
              </h3>
              <div className="mt-2 flex items-center gap-2 text-2xs text-slate-400 flex-wrap">
                <SourceBadge kind={kind} />
                <span className="truncate">{item.source?.name ?? '—'}</span>
                <span>· row {item.rowNumber}</span>
                <span>· imported {formatDate(item.importedAt)}</span>
              </div>
            </div>
          </div>

          {problems.length > 0 && (
            <div className="px-5 pt-4">
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                {problems.map((p) => (
                  <div key={p.text} className="flex items-start gap-2 text-2xs text-amber-200 leading-relaxed">
                    <span className="text-amber-400 shrink-0 mt-0.5">{p.icon}</span>
                    <span>{p.text}</span>
                  </div>
                ))}
                {editable && (
                  <p className="text-2xs text-amber-200/80 border-t border-amber-500/20 pt-2 leading-relaxed">
                    You can fix the details below and save. A warning goes away once what it is about is fixed.
                  </p>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="px-5 pt-4">
              <SheetError message={error.message} details={error.details} />
            </div>
          )}

          {editable ? (
            <>
              <Group title="Contact">
                <Field id="rl-firstName" label="First name" required>
                  <input id="rl-firstName" maxLength={100} value={form.firstName} onChange={set('firstName')} className={`${inputClass} ${badField === 'firstName' ? BAD : ''}`} />
                </Field>
                <Field id="rl-lastName" label="Last name">
                  <input id="rl-lastName" maxLength={100} value={form.lastName} onChange={set('lastName')} className={`${inputClass} ${badField === 'lastName' ? BAD : ''}`} />
                </Field>
                <div className="sm:col-span-2">
                  <Field
                    id="rl-phone"
                    label="Phone"
                    hint={phoneProblem && !('phone' in patch) ? 'This number has no country code, so it cannot be called. Pick the country and check the number.' : undefined}
                  >
                    <PhoneInput
                      id="rl-phone"
                      labelledBy="rl-phone-label"
                      value={form.phone}
                      onChange={(phone) => {
                        if (badField === 'phone') setBadField(null);
                        setForm((f) => ({ ...f, phone }));
                      }}
                      invalid={badField === 'phone'}
                      inputClassName={`${inputClass} font-mono`}
                      shape="py-2 rounded-lg"
                      size="sm"
                    />
                  </Field>
                </div>
                <div className="sm:col-span-2">
                  <Field id="rl-email" label="Email">
                    <input id="rl-email" type="email" maxLength={255} value={form.email} onChange={set('email')} className={`${inputClass} ${badField === 'email' ? BAD : ''}`} />
                  </Field>
                </div>
              </Group>

              <Group title="What they want">
                <Field id="rl-location" label="Location">
                  <input id="rl-location" maxLength={255} value={form.location} onChange={set('location')} className={inputClass} />
                </Field>
                <Field id="rl-timeline" label="Timeline">
                  <input id="rl-timeline" maxLength={100} value={form.timeline} onChange={set('timeline')} className={inputClass} />
                </Field>
                <Field id="rl-minBudget" label="Budget min">
                  <input id="rl-minBudget" inputMode="numeric" value={form.minBudget} onChange={set('minBudget')} className={inputClass} placeholder="e.g. 450000" />
                </Field>
                <Field id="rl-maxBudget" label="Budget max">
                  <input id="rl-maxBudget" inputMode="numeric" value={form.maxBudget} onChange={set('maxBudget')} className={inputClass} placeholder="e.g. 650000" />
                </Field>
                <Field id="rl-bedrooms" label="Bedrooms">
                  <input id="rl-bedrooms" inputMode="numeric" value={form.bedrooms} onChange={set('bedrooms')} className={inputClass} />
                </Field>
                <div className="sm:col-span-2">
                  <Field id="rl-notes" label="Notes">
                    <textarea id="rl-notes" rows={3} maxLength={2000} value={form.notes} onChange={set('notes')} className={`${inputClass} resize-y`} />
                  </Field>
                </div>
              </Group>

              <Section title="Not changed here">
                <Row label="Time zone" value={lead?.timezone ?? <span className="text-slate-500">Worked out from the phone number</span>} />
                {extras.map(([key, value]) => (
                  <Row key={key} label={prettify(key)} value={show(value)} />
                ))}
              </Section>
            </>
          ) : (
            <>
              <Section title="Contact">
                <Row label="First name" value={show(lead?.firstName)} />
                <Row label="Last name" value={show(lead?.lastName)} />
                <Row label="Phone" value={show(lead?.phone)} tone={lead?.phone && !lead.phoneValid ? 'warn' : 'plain'} />
                <Row label="Email" value={show(lead?.email)} tone={lead?.email && !lead.emailValid ? 'warn' : 'plain'} />
                <Row label="Time zone" value={lead?.timezone ?? <span className="text-slate-500">Worked out from the phone number</span>} />
              </Section>

              <Section title="What they want">
                <Row label="Location" value={show(lead?.location)} />
                <Row label="Timeline" value={show(lead?.timeline)} />
                <Row label="Budget min" value={lead?.minBudget === null || lead?.minBudget === undefined ? '—' : money.format(lead.minBudget)} />
                <Row label="Budget max" value={lead?.maxBudget === null || lead?.maxBudget === undefined ? '—' : money.format(lead.maxBudget)} />
                <Row label="Bedrooms" value={show(lead?.bedrooms)} />
                <Row label="Notes" value={show(lead?.motivation)} />
              </Section>

              {extras.length > 0 && (
                <Section title="Extra fields">
                  {extras.map(([key, value]) => (
                    <Row key={key} label={prettify(key)} value={show(value)} />
                  ))}
                </Section>
              )}
            </>
          )}
        </div>

        <div className="border-t border-slate-800 px-5 py-3 bg-slate-950/40 flex flex-wrap gap-2">
          {editable ? (
            <>
              <Button variant="secondary" onClick={close} disabled={saving}>
                Cancel
              </Button>
              <span className="flex-1" />
              <Button onClick={() => void save()} disabled={!changed || saving} loading={saving}>
                Save
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={onClose} className="flex-1">
              Close
            </Button>
          )}
        </div>
      </aside>
    </div>
  );
};
