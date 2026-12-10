import React, { useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ArrowRight, Check, CircleCheck, Mail, Send } from 'lucide-react';
import { ApiError, messageFor } from '../../../lib/api';
import { LEGAL_ENTITY } from '../../../content/legal';
import { sendContactMessage, type ContactTopic } from '../../../utils/contactApi';
import { BookDemoButton } from './BookDemo';
import { DEMO_HOST } from './demo';
import { Reveal } from './Reveal';

/**
 * Book a demo and Contact us, side by side: the demo pitch with its calendar
 * button on the left, a message form on the right. Used at the foot of the home
 * page (#contact) and on /contact. Messages are saved for the RealtyVA team
 * (POST /api/contact); nothing on this page promises a reply time.
 */
const TOPICS: Array<{ value: ContactTopic; label: string }> = [
  { value: 'demo', label: 'Seeing a demo' },
  { value: 'pricing', label: 'Pricing and plans' },
  { value: 'setup', label: 'Getting set up' },
  { value: 'partnership', label: 'A partnership' },
  { value: 'support', label: 'Help with my account' },
  { value: 'other', label: 'Something else' },
];

const DEMO_POINTS = [
  'A new lead texted, called and booked, start to finish',
  'Ask RealtyVA answering questions about leads',
  'What you connect: your forms, number and calendar',
];

/** What happens after "Book a demo" (the Calendly event: 30 minutes, web conferencing). */
const BOOKING_STEPS = ['Pick a time', 'Get an email invite', `Meet ${DEMO_HOST.split(' ')[0]} on video`];

type Field = 'topic' | 'name' | 'email' | 'company' | 'phone' | 'message';
export type ContactFormValues = Record<Field, string> & { website: string };
type Values = ContactFormValues;
type Errors = Partial<Record<Field, string>>;

const EMPTY: Values = {
  topic: '',
  name: '',
  email: '',
  company: '',
  phone: '',
  message: '',
  website: '',
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d\s().-]{7,30}$/;
const ORDER: Field[] = ['topic', 'name', 'email', 'company', 'phone', 'message'];

/** The form's own checks, run before sending; the server checks the same things again. */
export function checkContactForm(v: Values): Errors {
  const errors: Errors = {};
  if (!v.topic) errors.topic = 'Choose what we can help with.';
  if (!v.name.trim()) errors.name = 'Enter your name.';
  if (!EMAIL.test(v.email.trim())) errors.email = 'Enter a valid email address, like you@company.com.';
  if (v.phone.trim() && !PHONE.test(v.phone.trim())) errors.phone = 'Enter a valid phone number, or leave it blank.';
  if (!v.message.trim()) errors.message = 'Tell us a little about what you need.';
  return errors;
}

function failure(err: unknown): string {
  if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
    return `You’ve sent a few messages already. Please try again in a few minutes, or email ${LEGAL_ENTITY.contactEmail}.`;
  }
  if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') return messageFor(err);
  return `We couldn’t send your message. Please try again, or email ${LEGAL_ENTITY.contactEmail}.`;
}

const ContactForm: React.FC = () => {
  const { pathname } = useLocation();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<{ name: string; email: string } | null>(null);

  const set =
    (field: keyof Values) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
      const value = e.target.value;
      setValues((v) => ({ ...v, [field]: value }));
      if (field in errors) setErrors((er) => ({ ...er, [field]: undefined }));
    };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const found = checkContactForm(values);
    setErrors(found);
    setFailed(null);
    const first = ORDER.find((f) => found[f]);
    if (first) {
      form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    setSending(true);
    try {
      await sendContactMessage({
        topic: values.topic as ContactTopic,
        name: values.name.trim(),
        email: values.email.trim(),
        company: values.company.trim() || undefined,
        phone: values.phone.trim() || undefined,
        message: values.message.trim(),
        page: pathname,
        website: values.website || undefined,
      });
      setSentTo({
        name: values.name.trim().split(/\s+/)[0],
        email: values.email.trim(),
      });
      setValues(EMPTY);
    } catch (err) {
      setFailed(failure(err));
    } finally {
      setSending(false);
    }
  };

  if (sentTo) {
    return (
      <div className="lp-cf-done" role="status">
        <span className="lp-cf-done-icon" aria-hidden>
          <CircleCheck />
        </span>
        <h3>Thanks, {sentTo.name}. We got your message.</h3>
        <p>
          We’ll reply to <b>{sentTo.email}</b>. If you’d rather talk it through, you can also book a demo.
        </p>
        <div className="lp-cta-row center">
          <BookDemoButton className="lp-btn lp-btn-primary">
            Book a demo <ArrowRight />
          </BookDemoButton>
          <button type="button" className="lp-btn lp-btn-ghost" onClick={() => setSentTo(null)}>
            Send another message
          </button>
        </div>
      </div>
    );
  }

  const fid = (f: Field) => `${id}-${f}`;
  const describe = (f: Field) => (errors[f] ? `${fid(f)}-err` : undefined);
  const err = (f: Field) =>
    errors[f] ? (
      <span className="lp-cf-err" id={`${fid(f)}-err`}>
        {errors[f]}
      </span>
    ) : null;
  const field = (f: Field) => ({
    id: fid(f),
    name: f,
    value: values[f],
    onChange: set(f),
    'aria-invalid': errors[f] ? true : undefined,
    'aria-describedby': describe(f),
  });

  return (
    <form ref={form} className="lp-cf" onSubmit={submit} noValidate>
      <div className="lp-cf-row full">
        <label htmlFor={fid('topic')}>What can we help with?</label>
        <select {...field('topic')} required>
          <option value="" disabled>
            Choose one
          </option>
          {TOPICS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        {err('topic')}
      </div>
      <div className="lp-cf-row">
        <label htmlFor={fid('name')}>Full name</label>
        <input {...field('name')} type="text" autoComplete="name" maxLength={120} required />
        {err('name')}
      </div>
      <div className="lp-cf-row">
        <label htmlFor={fid('email')}>Work email</label>
        <input {...field('email')} type="email" autoComplete="email" inputMode="email" maxLength={255} required />
        {err('email')}
      </div>
      <div className="lp-cf-row">
        <label htmlFor={fid('company')}>
          Company <span>(optional)</span>
        </label>
        <input {...field('company')} type="text" autoComplete="organization" maxLength={160} />
        {err('company')}
      </div>
      <div className="lp-cf-row">
        <label htmlFor={fid('phone')}>
          Phone <span>(optional)</span>
        </label>
        <input {...field('phone')} type="tel" autoComplete="tel" inputMode="tel" maxLength={30} />
        {err('phone')}
      </div>
      <div className="lp-cf-row full">
        <label htmlFor={fid('message')}>Message</label>
        <textarea
          {...field('message')}
          rows={5}
          maxLength={5000}
          placeholder="How many leads you get, where they come from, and what you’d like help with."
          required
        />
        {err('message')}
      </div>
      {/* Hidden from people and screen readers; a bot that fills in every field fills this too. */}
      <div className="lp-cf-trap" aria-hidden>
        <label htmlFor={`${id}-website`}>Website</label>
        <input
          id={`${id}-website`}
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={values.website}
          onChange={set('website')}
        />
      </div>
      {failed && (
        <p className="lp-cf-failed full" role="alert">
          {failed}
        </p>
      )}
      <button type="submit" className="lp-btn lp-btn-primary lp-cf-send full" disabled={sending} aria-busy={sending}>
        {sending ? (
          <>
            <span className="lp-loader" aria-hidden /> Sending…
          </>
        ) : (
          <>
            Send message <Send />
          </>
        )}
      </button>
      <p className="lp-cf-note full">
        We use these details only to reply to you. See our <Link to="/privacy">Privacy Policy</Link>.
      </p>
    </form>
  );
};

/**
 * `page`: on /contact, which has its own heading, so the section is not a
 * landmark of its own and the pitch's heading stays an h2 under the page's h1.
 */
export const ContactSection: React.FC<{ page?: boolean }> = ({ page = false }) => {
  const grid = (
    <div className="lp-contact">
      <Reveal className="lp-contact-pitch">
        <div className="lp-contact-glow" aria-hidden />
        <span className="lp-eyebrow">Book a demo</span>
        <h2 id="lp-contact-title" className="lp-h2">
          See RealtyVA <em>before you sign up.</em>
        </h2>
        <p className="lp-lede">
          Book a 30-minute video call with {DEMO_HOST}. You’ll see the whole flow, from a new lead to a booked
          meeting, and get your questions about setup answered.
        </p>
        <ul className="lp-ticks">
          {DEMO_POINTS.map((p) => (
            <li key={p}>
              <Check />
              {p}
            </li>
          ))}
        </ul>
        <div className="lp-cta-row">
          <BookDemoButton className="lp-btn lp-btn-primary">
            Book a demo <ArrowRight />
          </BookDemoButton>
          <Link className="lp-btn lp-btn-ghost" to="/signup">
            Create your organization
          </Link>
        </div>
        <ol className="lp-contact-steps" aria-label="How booking works">
          {BOOKING_STEPS.map((step, i) => (
            <li key={step}>
              <span aria-hidden>{i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
        <p className="lp-contact-mail">
          <Mail /> Prefer email? Write to{' '}
          <a href={`mailto:${LEGAL_ENTITY.contactEmail}`}>{LEGAL_ENTITY.contactEmail}</a>
        </p>
      </Reveal>

      <Reveal className="lp-contact-card" delay={0.08}>
        <h3>Contact us</h3>
        <p>Questions about demos, pricing, setup or anything else. Send a message and we’ll reply by email.</p>
        <ContactForm />
      </Reveal>
    </div>
  );

  if (page) return grid;
  return (
    <section className="lp-section lp-contact-sec" id="contact" aria-labelledby="lp-contact-title">
      <div className="lp-wrap">{grid}</div>
    </section>
  );
};
