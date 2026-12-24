import React from 'react';
import { Link } from 'react-router-dom';
import { Info } from 'lucide-react';

/**
 * What a Google connection lets RealtyVA see and do, shown next to the Connect button of
 * Google Sheets, Google Forms and Gmail, before Google's consent screen opens. It must
 * match the scopes each adapter requests (backend adapters' requiredScopes) and the
 * "Google user data" section of the Privacy Policy (content/privacy.ts): change them together.
 */
const ACCESS: Record<string, { permissions: string[]; use: string }> = {
  'google-sheet': {
    permissions: ['See, edit, create and delete only the specific Google Drive files you use with RealtyVA', 'See your Google account’s email address'],
    use: 'You choose a spreadsheet in Google’s own file picker, and RealtyVA can open only that one, so its rows can become leads. Google words this permission more broadly than we use it: RealtyVA only reads. It never changes, adds to or deletes anything in your sheets.',
  },
  'google-forms': {
    permissions: ['See, edit, create and delete only the specific Google Drive files you use with RealtyVA', 'See your Google account’s email address'],
    use: 'You choose a form in Google’s own file picker, and RealtyVA can open only that one: its questions, so you can match them to lead fields, and its responses, so each one can become a lead. Google words this permission more broadly than we use it: RealtyVA only reads. It never changes a form or its responses.',
  },
  'google-mail': {
    permissions: ['Read your email and labels (read-only)', 'Send email on your behalf'],
    use: 'Emails in the label you choose can become leads. Ask RealtyVA searches and reads the emails you ask it about, and sends an email only after you approve that exact email. Only you can use your mailbox in RealtyVA. Nothing is deleted, archived, labeled or drafted.',
  },
};

export const hasGoogleDataDisclosure = (providerId: string | null | undefined): boolean => !!providerId && providerId in ACCESS;

export const GoogleDataDisclosure: React.FC<{ providerId: string }> = ({ providerId }) => {
  const access = ACCESS[providerId];
  if (!access) return null;
  return (
    <div role="note" className="rounded-xl border border-slate-700 bg-slate-900/60 p-3.5 space-y-2">
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
        <Info className="w-4 h-4 text-sky-400 shrink-0" />
        What Google will ask you to allow
      </div>
      <ul className="list-disc pl-5 space-y-0.5 text-xs text-slate-300">
        {access.permissions.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <p className="text-xs leading-relaxed text-slate-400">{access.use}</p>
      <p className="text-xs leading-relaxed text-slate-400">
        Your Google data is used only for these features, never for ads or to train AI models. Content is sent to our AI
        provider only when you ask Ask RealtyVA about it. Disconnect at any time here, which deletes the access RealtyVA
        stores, or remove it from your Google Account. To have your data deleted, email us. Details are in our{' '}
        <Link to="/privacy#google-user-data" target="_blank" rel="noopener" className="text-sky-400 underline hover:text-sky-300">
          Privacy Policy
        </Link>
        .
      </p>
    </div>
  );
};
