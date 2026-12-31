import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  CheckCircle2,
  Eye,
  EyeOff,
  MailWarning,
  ShieldCheck,
  UserCog,
  UserPlus,
  X,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import {
  createMember,
  listPermissionGroups,
  updateMember,
  type CreatedMember,
  type MemberUpdate,
  type PermissionGroup,
  type Role,
  type TeamMember,
  USER_SOURCE_LABEL,
} from '../../utils/usersApi';
import { PermissionMatrix, actionsHeld, rolePages } from '../roles/permissionUi';
import { DEFAULT_WORKING_HOURS, normalizeWeek, summarizeWeek, type WorkingDay } from '../../utils/workingHours';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { PhoneInput } from '../common/PhoneInput';
import { browserTimeZone, emailError, nameError, phoneError, toE164 } from '../../lib/validation';
import { WorkingHoursEditor, invalidDay } from '../team/WorkingHoursEditor';
import { IconButton, Button } from '../common/Button';
import { useConfirmClose } from '../common/SheetModal';

const MIN_PASSWORD_LENGTH = 8;
const DEFAULT_MAX_LEADS = 25;
const MAX_LEADS_LIMIT = 1000;

/** "Austin, 78704; round rock" → ['austin', '78704', 'round rock']: what the server keeps. */
const parseAreas = (text: string): string[] => [
  ...new Set(
    text
      .split(/[,;\n]/)
      .map((a) => a.trim().toLowerCase().replace(/\s+/g, ' '))
      .filter(Boolean),
  ),
];
const sameAreas = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

const sameWeek = (a: readonly WorkingDay[], b: readonly WorkingDay[]): boolean =>
  JSON.stringify(normalizeWeek(a)) === JSON.stringify(normalizeWeek(b));

interface MemberFormModalProps {
  orgId: string;
  /** Every role of the organization; the picker offers these. */
  roles: Role[];
  /** The member being edited; omitted to add a new one. */
  member?: TeamMember;
  /** A new member's starting timezone and hours: the organization's settings, when known. */
  defaults?: { timezone: string; workingHours: WorkingDay[] };
  /** The signed-in user's id: they cannot change their own roles here. */
  currentUserId?: string;
  onClose: () => void;
  /** Called after the server confirms, so the list can reload. */
  onSaved: (member: TeamMember) => void;
}

const field =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 disabled:opacity-60';
const label = 'block text-slate-300 font-semibold mb-1.5';
const optional = <span className="font-normal text-slate-500">(optional)</span>;

type ContactField = 'firstName' | 'lastName' | 'email' | 'phone' | 'maxLeads' | 'areas' | 'roles' | 'password';
/** In the order they appear, so a failed save points at the first one to fix. */
const CONTACT_FIELDS: ContactField[] = ['firstName', 'lastName', 'email', 'phone', 'maxLeads', 'areas', 'roles', 'password'];
const FIELD_IDS: Record<ContactField, string> = {
  firstName: 'member-first-name',
  lastName: 'member-last-name',
  email: 'member-email',
  phone: 'member-phone',
  maxLeads: 'member-max-leads',
  areas: 'member-areas',
  roles: 'member-roles',
  password: 'member-password',
};

/** A field's problem in red, or its hint when there is none. */
const FieldProblem: React.FC<{ message: string | null; hint?: string }> = ({ message, hint }) =>
  message ? (
    <p role="alert" className="text-rose-400 mt-1.5 leading-snug">{message}</p>
  ) : hint ? (
    <p className="text-slate-500 mt-1.5 leading-snug">{hint}</p>
  ) : null;

/** A titled block of the form. */
const Section: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="space-y-4">
    <div className="flex items-baseline justify-between gap-2 border-b border-slate-800 pb-2">
      <h4 className="text-2xs font-bold uppercase tracking-wider text-slate-400">{title}</h4>
      {hint && <span className="text-2xs text-slate-500">{hint}</span>}
    </div>
    {children}
  </section>
);

/**
 * Add or edit a team member. Mounted only while open, so its state always
 * starts from the member (or empty) instead of needing a reset.
 *
 * Adding asks for no password: the server generates one and emails it with
 * the sign-in email to the new member, and the modal then says whether that
 * email went out. Editing sends only what changed; its optional password field
 * is an admin reset — the way in when the welcome email never arrived.
 */
export const MemberFormModal: React.FC<MemberFormModalProps> = ({
  orgId,
  roles,
  member,
  defaults,
  currentUserId,
  onClose,
  onSaved,
}) => {
  const editing = member !== undefined;
  const defaultRole = roles.find((r) => r.name.toLowerCase() === 'agent') ?? roles.find((r) => !r.isSystem) ?? roles[0];

  const [firstName, setFirstName] = useState(member?.firstName ?? '');
  const [lastName, setLastName] = useState(member?.lastName ?? '');
  const [email, setEmail] = useState(member?.email ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');
  const [roleIds, setRoleIds] = useState<string[]>(
    member ? member.roles.map((r) => r.id) : defaultRole ? [defaultRole.id] : [],
  );
  const [timezone, setTimezone] = useState(member?.timezone ?? defaults?.timezone ?? browserTimeZone());
  const [maxLeads, setMaxLeads] = useState(String(member?.maxActiveLeads ?? DEFAULT_MAX_LEADS));
  const [workingHours, setWorkingHours] = useState<WorkingDay[]>(normalizeWeek(member?.workingHours ?? defaults?.workingHours ?? DEFAULT_WORKING_HOURS));
  const [liveTransfers, setLiveTransfers] = useState(member?.acceptsLiveTransfers ?? false);
  const [areasText, setAreasText] = useState((member?.serviceAreas ?? []).join(', '));
  /** What this member gets alone, on top of their roles. */
  const [extras, setExtras] = useState<string[]>(member?.extraPermissions ?? []);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The plan's member limit was hit: the error gets a way to the plans.
  /** Set once a new member is created; the form is replaced by the outcome. */
  const [created, setCreated] = useState<CreatedMember | null>(null);
  // A field's problem shows once it has been left, or the form was submitted.
  const [touched, setTouched] = useState<Partial<Record<ContactField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  /** A server answer about one field (email taken, phone taken): shown under that field until it changes. */
  const [serverProblem, setServerProblem] = useState<{ field: ContactField; message: string } | null>(null);

  const [hoursOpen, setHoursOpen] = useState(false);
  // A member brought in from a calendar keeps that calendar's hours: shown, never changed here (the server refuses too).
  const hoursFrom = member && member.source && member.source !== 'web' ? (USER_SOURCE_LABEL[member.source] ?? 'their calendar') : null;

  const isSelf = editing && member.id === currentUserId;
  // A live transfer rings their phone: without a number the choice is off and cannot be turned on.
  const hasPhone = phone.trim() !== '' && phone.trim() !== '+';
  const takesTransfers = liveTransfers && hasPhone;
  const changePhone = (next: string): void => {
    setPhone(next);
    if (!next.trim() || next.trim() === '+') setLiveTransfers(false);
    if (serverProblem?.field === 'phone') setServerProblem(null);
  };
  const leadCap = Number(maxLeads);
  const leadCapValid = maxLeads.trim() !== '' && Number.isInteger(leadCap) && leadCap >= 0 && leadCap <= MAX_LEADS_LIMIT;

  // What the form held when it opened; any difference makes closing ask first, so a stray Escape does not lose it.
  const snapshot = JSON.stringify([firstName, lastName, email, phone, [...roleIds].sort(), timezone, maxLeads, workingHours, liveTransfers, areasText, password, [...extras].sort()]);
  const [initial] = useState(snapshot);
  const dirty = !created && snapshot !== initial;
  const confirmClose = useConfirmClose(dirty, onClose);

  const close = (): void => {
    if (!saving) confirmClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** Only what changed, so an unrelated edit never re-checks email uniqueness. */
  const changes = (): MemberUpdate => {
    if (!member) return {};
    const out: MemberUpdate = {};
    if (firstName.trim() !== member.firstName) out.firstName = firstName.trim();
    if (lastName.trim() !== member.lastName) out.lastName = lastName.trim();
    if (email.trim().toLowerCase() !== member.email.toLowerCase()) out.email = email.trim();
    if ((hasPhone ? phone.trim() : '') !== (member.phone ?? '')) out.phone = hasPhone ? (toE164(phone) ?? phone.trim()) : null;
    if (timezone !== member.timezone) out.timezone = timezone;
    if (leadCapValid && leadCap !== member.maxActiveLeads) out.maxActiveLeads = leadCap;
    if (!hoursFrom && !sameWeek(workingHours, member.workingHours ?? DEFAULT_WORKING_HOURS)) out.workingHours = workingHours;
    if (takesTransfers !== (member.acceptsLiveTransfers ?? false)) out.acceptsLiveTransfers = takesTransfers;
    if (!sameAreas(parseAreas(areasText), member.serviceAreas ?? [])) out.serviceAreas = parseAreas(areasText);
    const current = member.roles.map((r) => r.id);
    if (roleIds.length !== current.length || roleIds.some((id) => !current.includes(id))) out.roleIds = roleIds;
    if (password) out.password = password;
    if (!sameSet(extras, member.extraPermissions ?? [])) out.extraPermissions = extras;
    return out;
  };

  const pending = changes();
  const nothingToSave = editing && Object.keys(pending).length === 0;

  // A new member's details are all checked; an edit checks the ones it changes, so a name brought in
  // from a calendar never blocks an unrelated change. The phone is optional; one that is typed must be valid.
  const problems: Record<ContactField, string | null> = {
    firstName: !editing || 'firstName' in pending ? nameError(firstName, { label: 'First name' }) : null,
    lastName: !editing || 'lastName' in pending ? nameError(lastName, { label: 'Last name' }) : null,
    email: !editing || 'email' in pending ? emailError(email, { allowDisposable: false }) : null,
    phone: hasPhone ? phoneError(phone, { required: false }) : null,
    maxLeads: leadCapValid ? null : `Enter a whole number from 0 to ${MAX_LEADS_LIMIT}.`,
    areas: parseAreas(areasText).length === 0 ? 'Add at least one ZIP code or city they cover.' : null,
    roles: roleIds.length === 0 ? 'Choose at least one role.' : null,
    password: editing && password && password.length < MIN_PASSWORD_LENGTH ? `Use at least ${MIN_PASSWORD_LENGTH} characters.` : null,
  };
  const areas = parseAreas(areasText);
  const shown = (f: ContactField): string | null =>
    (submitted || touched[f] ? problems[f] : null) ?? (serverProblem?.field === f ? serverProblem.message : null);

  /** Scroll to a field and put the cursor in it. */
  const goTo = (f: ContactField): void => {
    const el = document.getElementById(FIELD_IDS[f]);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.focus({ preventScroll: true });
  };
  const leave = (f: ContactField) => () => setTouched((t) => (t[f] ? t : { ...t, [f]: true }));
  const fieldClass = (f: ContactField): string => `${field} ${shown(f) ? '!border-rose-500/70' : ''}`;

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving) return;

    setSubmitted(true);
    const firstProblem = CONTACT_FIELDS.find((f) => problems[f]);
    if (firstProblem) {
      setError(problems[firstProblem]);
      goTo(firstProblem);
      return;
    }
    if (!hoursFrom && invalidDay(workingHours) !== -1) {
      setError('Every working day must end after it starts.');
      setHoursOpen(true);
      return;
    }

    setSaving(true);
    setError(null);
    setServerProblem(null);
    try {
      if (editing) {
        onSaved(await updateMember(member.id, pending));
        toast.success('Member updated.');
        onClose();
        return;
      }
      const result = await createMember({
        orgId,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        phone: hasPhone ? (toE164(phone) ?? phone.trim()) : null,
        timezone,
        maxActiveLeads: leadCap,
        workingHours,
        acceptsLiveTransfers: takesTransfers,
        serviceAreas: parseAreas(areasText),
        roleIds,
      });
      onSaved(result);
      if (result.credentialsEmail.sent) toast.success('Member added.');
      else toast.warn('Member added, but the sign-in email was not sent. Use Edit to set a password.');
      // Stay open: whether the sign-in details reached them is the one thing
      // the owner must see, and closing would hide a failed email.
      setCreated(result);
      setSaving(false);
    } catch (err) {
      const message = messageFor(err);
      setError(message);
      setSaving(false);
      // An email or a number already in use: also under that field, and take them there.
      const field: ContactField | null = /phone/i.test(message) && /already|exists|used/i.test(message) ? 'phone' : /email/i.test(message) && /already|exists|used/i.test(message) ? 'email' : null;
      if (field) {
        setServerProblem({ field, message });
        goTo(field);
      }
    }
  };

  const Icon = editing ? UserCog : UserPlus;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-scrim backdrop-blur-[2px] animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="member-form-title"
    >
      <div
        className={`relative w-full ${created ? 'max-w-lg' : 'max-w-5xl'} bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden text-slate-100 max-h-[94vh] flex flex-col`}
      >
        <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-600/20 text-emerald-400 flex items-center justify-center border border-emerald-500/30 shrink-0">
              <Icon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 id="member-form-title" className="text-base font-bold text-white truncate">
                {editing ? `Edit ${member.firstName} ${member.lastName}` : 'Add member'}
              </h3>
              <p className={`text-xs text-slate-400 ${editing ? 'truncate' : ''}`}>
                {editing ? [member.email, member.roles.map((r) => r.name).join(', ')].filter(Boolean).join(' · ') : 'They get an email with a link to set their password.'}
              </p>
            </div>
          </div>
          <IconButton onClick={close} disabled={saving} aria-label="Close" className="shrink-0" icon={<X />} />
        </div>

        {created ? (
          <CreatedResult member={created} onDone={onClose} />
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col min-h-0 text-xs">
            <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-6 py-6 space-y-7">

            <div className="grid gap-x-10 gap-y-7 lg:grid-cols-2">
              <div className="space-y-7 min-w-0">
            <Section title="Profile">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className={label} htmlFor="member-first-name">First name</label>
                  <input
                    id="member-first-name"
                    className={fieldClass('firstName')}
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    onBlur={leave('firstName')}
                    aria-invalid={shown('firstName') ? true : undefined}
                    autoComplete="off"
                    maxLength={100}
                    required
                    disabled={saving}
                  />
                  <FieldProblem message={shown('firstName')} />
                </div>
                <div>
                  <label className={label} htmlFor="member-last-name">Last name</label>
                  <input
                    id="member-last-name"
                    className={fieldClass('lastName')}
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    onBlur={leave('lastName')}
                    aria-invalid={shown('lastName') ? true : undefined}
                    autoComplete="off"
                    maxLength={100}
                    required
                    disabled={saving}
                  />
                  <FieldProblem message={shown('lastName')} />
                </div>
              </div>

              <div className="grid gap-4">
                <div>
                  <label className={label} htmlFor="member-email">Email</label>
                  <input
                    id="member-email"
                    type="email"
                    className={fieldClass('email')}
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (serverProblem?.field === 'email') setServerProblem(null);
                    }}
                    onBlur={leave('email')}
                    aria-invalid={shown('email') ? true : undefined}
                    autoComplete="off"
                    maxLength={254}
                    placeholder="name@company.com"
                    required
                    disabled={saving}
                  />
                  <FieldProblem message={shown('email')} hint="They sign in with this." />
                </div>
                <div>
                  <label className={label} htmlFor="member-phone" id="member-phone-label">
                    Phone {optional}
                  </label>
                  <PhoneInput
                    id="member-phone"
                    labelledBy="member-phone-label"
                    value={phone}
                    onChange={changePhone}
                    onBlur={leave('phone')}
                    invalid={Boolean(shown('phone'))}
                    disabled={saving}
                    inputClassName={field}
                    shape="py-2 rounded-lg"
                    size="sm"
                    placeholder="9999999999"
                    countryClassName="w-[5.75rem]"
                  />
                  <FieldProblem message={shown('phone')} hint="Only needed for live transfers." />
                </div>
              </div>
            </Section>

            <Section title="Leads and calls">
              <div>
                <label className={label} htmlFor="member-areas">
                  Areas they cover
                </label>
                <input
                  id="member-areas"
                  className={fieldClass('areas')}
                  value={areasText}
                  onChange={(e) => setAreasText(e.target.value)}
                  onBlur={leave('areas')}
                  aria-invalid={shown('areas') ? true : undefined}
                  placeholder="78704, 78745, Austin, Round Rock"
                  aria-required="true"
                  disabled={saving}
                />
                <FieldProblem message={shown('areas')} hint="ZIP codes or cities, separated by commas." />
                {areas.length > 0 && (
                  <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`${areas.length} ${areas.length === 1 ? 'area' : 'areas'}`}>
                    {areas.slice(0, 12).map((a) => (
                      <li key={a} className="rounded-md bg-slate-800/70 border border-slate-700/70 px-2 py-0.5 text-2xs font-semibold text-slate-200 capitalize">
                        {a}
                      </li>
                    ))}
                    {areas.length > 12 && <li className="px-1 py-0.5 text-2xs text-slate-500">+{areas.length - 12} more</li>}
                  </ul>
                )}
              </div>
              <label
                className={`flex items-start gap-3 rounded-xl border px-3.5 py-3 ${
                  takesTransfers ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-slate-800 bg-slate-950/40'
                } ${hasPhone ? 'text-slate-300 cursor-pointer' : 'text-slate-500 cursor-not-allowed'}`}
              >
                <input
                  type="checkbox"
                  checked={takesTransfers}
                  onChange={(e) => setLiveTransfers(e.target.checked)}
                  disabled={saving || !hasPhone}
                  aria-describedby="member-transfers-hint"
                  className="accent-emerald-500 mt-0.5 disabled:cursor-not-allowed"
                />
                <span>
                  <span className="font-semibold">Takes live transfers</span>
                  <span id="member-transfers-hint" className="block mt-0.5 text-slate-500 font-normal leading-snug">
                    {hasPhone
                      ? 'Rings their phone when a ready lead is on an AI call, in working hours.'
                      : 'Add a phone number to turn this on.'}
                  </span>
                </span>
              </label>
            </Section>
              </div>
              <div className="space-y-7 min-w-0">
            <Section title="Access">
              <div>
                <span className="block text-slate-300 font-semibold mb-1" id="member-roles-label">
                  Roles
                </span>
                <RoleMultiSelect roles={roles} selected={roleIds} onChange={setRoleIds} disabled={saving || isSelf} invalid={Boolean(shown('roles'))} />
                <FieldProblem message={shown('roles')} hint={isSelf ? 'You cannot change your own roles.' : 'They get every permission of each role.'} />
              </div>
              {editing && (
                <ExtraPermissions
                  name={firstName.trim() || member.firstName}
                  roles={roles.filter((r) => roleIds.includes(r.id))}
                  extras={extras}
                  onChange={setExtras}
                  disabled={saving || isSelf}
                  isSelf={isSelf}
                />
              )}
              {editing && isSelf ? (
                <p className="text-slate-500">To change your own password, use Change password in your profile menu.</p>
              ) : editing ? (
                <div>
                  <label className={label} htmlFor="member-password">
                    New password {optional}
                  </label>
                  <div className="relative">
                    <input
                      id="member-password"
                      type={showPassword ? 'text' : 'password'}
                      className={`${fieldClass('password')} pr-10`}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={leave('password')}
                      aria-invalid={shown('password') ? true : undefined}
                      autoComplete="new-password"
                      maxLength={128}
                      disabled={saving}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <FieldProblem
                    message={shown('password')}
                    hint={password ? 'Saving signs them out everywhere. Share it with them safely.' : 'Leave empty to keep their current password.'}
                  />
                </div>
              ) : null}
            </Section>

            <Section title="Work setup">
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className={label} htmlFor="member-timezone">
                    Timezone
                  </label>
                  <TimezoneSelect
                    id="member-timezone"
                    shape="py-2 rounded-lg"
                    value={timezone}
                    onChange={setTimezone}
                    disabled={saving}
                  />
                </div>
                <div>
                  <label className={label} htmlFor="member-max-leads">
                    Lead capacity
                  </label>
                  <div className="relative">
                    <input
                      id="member-max-leads"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={MAX_LEADS_LIMIT}
                      step={1}
                      className={`${fieldClass('maxLeads')} pr-24`}
                      value={maxLeads}
                      onChange={(e) => setMaxLeads(e.target.value)}
                      onBlur={leave('maxLeads')}
                      aria-invalid={shown('maxLeads') ? true : undefined}
                      disabled={saving}
                    />
                    <span className="absolute inset-y-0 right-3 flex items-center text-slate-500 pointer-events-none">
                      active leads
                    </span>
                  </div>
                </div>
              </div>
              <FieldProblem message={shown('maxLeads')} hint="Lead capacity: the most leads they hold at once. 0 = no new leads." />
            </Section>
              </div>
            </div>

            {/* Last, and folded: most members keep the office's hours. */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40">
              <button
                type="button"
                onClick={() => setHoursOpen((o) => !o)}
                aria-expanded={hoursOpen}
                aria-controls="member-working-hours"
                className="w-full flex items-center gap-3 px-3.5 py-3 text-left cursor-pointer"
              >
                <CalendarClock className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden />
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-2 text-slate-200 font-semibold">
                    Working hours
                    {hoursFrom && (
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-2xs font-semibold text-slate-400">From {hoursFrom} · view only</span>
                    )}
                  </span>
                  <span className="block text-slate-500 truncate">
                    {summarizeWeek(workingHours)} · {timezone.replace(/_/g, ' ')}
                  </span>
                </span>
                <ChevronDown className={`w-4 h-4 text-slate-500 shrink-0 transition-transform ${hoursOpen ? 'rotate-180' : ''}`} aria-hidden />
              </button>
              {hoursOpen && (
                <div id="member-working-hours" className="border-t border-slate-800 px-3.5 py-3.5 space-y-3.5">
                  <p className="text-slate-400 leading-relaxed max-w-3xl">
                    {hoursFrom
                      ? `Live transfers ring only inside these hours. They come from ${hoursFrom} and cannot be changed in RealtyVA.`
                      : 'Live transfers ring only inside these hours. This member was added in RealtyVA, so you can change them here.'}
                  </p>
                  <div className="max-w-2xl">
                    <WorkingHoursEditor value={workingHours} onChange={setWorkingHours} disabled={saving || Boolean(hoursFrom)} />
                  </div>
                </div>
              )}
            </div>
            </div>
            <div className="shrink-0 px-6 py-3.5 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2.5">
              {/* The one place a failed save is told: next to Save, seen wherever the form is scrolled to. */}
              {error && !saving && (
                <p role="alert" className="mr-auto min-w-0 flex items-start gap-1.5 text-rose-300 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden />
                  <span className="min-w-0">
                    Not saved: {error}
                  </span>
                </p>
              )}
              {!error && dirty && !nothingToSave && !saving && (
                <p className="mr-auto flex items-center gap-1.5 text-amber-200/90">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400" aria-hidden />
                  Unsaved changes
                </p>
              )}
              <Button variant="secondary" onClick={close} disabled={saving}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={nothingToSave}
                loading={saving}
                title={nothingToSave ? 'Nothing has changed yet' : undefined}
              >
                {editing ? 'Save changes' : 'Add member'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

/**
 * Permissions for this member alone, on top of their roles: the Roles screen's page list, with what
 * their roles already give ticked and marked "From their role". Folded away until opened, unless they
 * already have some. An Owner has everything, so there is nothing to add.
 */
const ExtraPermissions: React.FC<{
  name: string;
  /** The roles picked in the form right now. */
  roles: Role[];
  extras: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
  isSelf: boolean;
}> = ({ name, roles, extras, onChange, disabled, isSelf }) => {
  const [groups, setGroups] = useState<PermissionGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(extras.length > 0);

  useEffect(() => {
    let live = true;
    listPermissionGroups().then(
      (g) => live && setGroups(g),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  const owner = roles.some((r) => r.isSystem);
  const fromRoles = [...new Set(roles.flatMap((r) => r.permissions))];
  // Pages where they get something alone (beyond what a role gives).
  const added = groups ? rolePages(groups).filter((g) => actionsHeld(extras, g).some((a) => !actionsHeld(fromRoles, g).includes(a))).length : 0;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/40">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-3 px-3.5 py-3 text-left cursor-pointer"
      >
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden />
        <span className="flex-1 min-w-0">
          <span className="block text-slate-200 font-semibold">Extra permissions for {name}</span>
          <span className="block text-slate-500">
            {owner ? 'Owners have every permission.' : added ? `${added} ${added === 1 ? 'page' : 'pages'} added, only for them` : 'Only for them, on top of their roles'}
          </span>
        </span>
        <ChevronDown className={`w-4 h-4 text-slate-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <div className="border-t border-slate-800">
          {owner ? (
            <p className="px-3 py-3 text-slate-400">An Owner can open every page and do everything, so nothing needs adding.</p>
          ) : failed ? (
            <p className="px-3 py-3 text-rose-300">The permission list could not load. Close and open this again.</p>
          ) : !groups ? (
            <p className="px-3 py-3 text-slate-500">Loading…</p>
          ) : (
            <>
              <p className="px-3 pt-2.5 text-slate-500">
                {isSelf
                  ? 'You cannot change your own access.'
                  : 'Pick what they can do on each page. What their roles already give is ticked and marked "From their role".'}
              </p>
              <PermissionMatrix groups={groups} granted={extras} fixed={fromRoles} disabled={disabled} onChange={onChange} />
              {extras.length > 0 && !disabled && (
                <div className="px-3 py-2 border-t border-slate-800 text-right">
                  <button type="button" onClick={() => onChange([])} className="font-semibold text-slate-400 hover:text-rose-300 cursor-pointer">
                    Remove all extra permissions
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * The organization's roles as a dropdown with a tick per role, so several can be picked (Owner first).
 * The closed box lists what is picked. The list is fixed to the window, measured from the box, so the
 * form's scrolling body never clips it; it opens upward when there is no room below.
 */
const RoleMultiSelect: React.FC<{
  roles: Role[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  invalid?: boolean;
}> = ({ roles, selected, onChange, disabled, invalid }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const place = (): void => {
    const r = boxRef.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 260 && r.top > below;
    setPos(up ? { position: 'fixed', left: r.left, width: r.width, bottom: window.innerHeight - r.top + 6 } : { position: 'fixed', left: r.left, width: r.width, top: r.bottom + 6 });
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    // Captured and stopped, so Escape closes this list and not the dialog around it.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onScroll = (e: Event): void => {
      if (!listRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open]);

  if (roles.length === 0) {
    return <p className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-slate-500">No roles available</p>;
  }
  const toggle = (id: string): void => onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  const picked = roles.filter((r) => selected.includes(r.id));

  return (
    <div ref={boxRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        id="member-roles"
        aria-labelledby="member-roles-label"
        aria-invalid={invalid ? true : undefined}
        disabled={disabled}
        onClick={() => {
          if (!open) place();
          setOpen((o) => !o);
        }}
        className={`${field} min-h-[2.375rem] flex items-center gap-2 text-left ${open ? '!border-emerald-500' : invalid ? '!border-rose-500/70' : ''} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
      >
        <span className="flex-1 min-w-0 flex flex-wrap gap-1">
          {picked.length === 0 ? (
            <span className="text-slate-500">Choose roles</span>
          ) : (
            picked.map((r) => (
              <span key={r.id} className="inline-flex items-center rounded-md bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 text-2xs font-semibold text-emerald-200">
                {r.name}
              </span>
            ))
          )}
        </span>
        <ChevronDown className={`w-4 h-4 text-slate-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-multiselectable="true"
          aria-labelledby="member-roles-label"
          style={pos}
          className="z-[60] max-h-60 overflow-y-auto custom-scrollbar rounded-lg border border-slate-700 bg-slate-900 shadow-2xl py-1"
        >
          {roles.map((role) => {
            const on = selected.includes(role.id);
            return (
              <button
                key={role.id}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => toggle(role.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs cursor-pointer transition-colors ${on ? 'bg-emerald-500/5' : 'hover:bg-slate-800/60'}`}
              >
                <span className={`w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 ${on ? 'bg-emerald-600 border-emerald-500 text-on-accent' : 'border-slate-600'}`}>
                  {on && <Check className="w-3 h-3" strokeWidth={3} />}
                </span>
                <span className="flex-1 min-w-0">
                  <span className={`flex items-center gap-1 font-semibold ${on ? 'text-white' : 'text-slate-300'}`}>
                    {role.isSystem && <ShieldCheck className="w-3 h-3 text-emerald-400" aria-hidden />}
                    {role.name}
                  </span>
                  {role.description && <span className="block text-2xs text-slate-500 truncate">{role.description}</span>}
                </span>
                <span className="text-2xs text-slate-500 shrink-0">{role.isSystem ? 'Full access' : `${role.permissions.length} permissions`}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

/** What happened after an add: the account exists either way; the email may not have gone. */
const CreatedResult: React.FC<{ member: CreatedMember; onDone: () => void }> = ({ member, onDone }) => {
  const { sent, to, reason } = member.credentialsEmail;
  return (
    <div className="p-5 space-y-4 text-xs">
      <div className="flex items-start gap-3">
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
            sent
              ? 'bg-emerald-600/20 text-emerald-400 border-emerald-500/30'
              : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
          }`}
        >
          {sent ? <CheckCircle2 className="w-5 h-5" /> : <MailWarning className="w-5 h-5" />}
        </div>
        <div className="space-y-1 min-w-0">
          <h4 className="text-sm font-bold text-white">
            {member.firstName} {member.lastName} has been added
          </h4>
          {sent ? (
            <p className="text-slate-300 leading-relaxed">
              A link to choose their password was sent to <span className="font-semibold text-white break-all">{to}</span>.
              It works once, for 7 days. After that, they can use Forgot password on the sign-in page.
            </p>
          ) : (
            <p className="text-amber-200/90 leading-relaxed">
              {reason ?? 'The welcome email could not be sent'}, so they do not have a password yet. Use{' '}
              <span className="font-semibold">Edit</span> on their row to set one, and share it with them securely.
            </p>
          )}
        </div>
      </div>
      <div className="flex justify-end">
        <Button onClick={onDone} autoFocus>
          Done
        </Button>
      </div>
    </div>
  );
};
