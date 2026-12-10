import {Eye, EyeOff, KeyRound, Lock, Mail, ShieldCheck} from 'lucide-react';
import {useState} from 'react';
import {Button, Input} from '@/components/ui';
import {currentMrr, organizations} from '@/data/seed';
import {useApp} from '@/lib/app';
import {compact, money} from '@/lib/format';

export const Login = () => {
  const {signIn} = useApp();
  const [email, setEmail] = useState('admin@realtyva.ai');
  const [password, setPassword] = useState('demo-password');
  const [show, setShow] = useState(false);
  const [step, setStep] = useState<'password' | 'otp'>('password');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (step === 'password') {
      if (!email.includes('@') || password.length < 4) return setErr('Enter your admin email and password.');
      setBusy(true);
      setTimeout(() => (setBusy(false), setStep('otp')), 600);
      return;
    }
    if (!/^\d{6}$/.test(otp)) return setErr('Enter the 6-digit code from your authenticator app.');
    setBusy(true);
    setTimeout(signIn, 500);
  };

  return (
    <div className="grid min-h-full lg:grid-cols-[1.05fr_1fr]">
      <div className="relative hidden overflow-hidden border-r border-line bg-surface lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute -top-40 -left-40 size-[520px] rounded-full bg-brand-500/20 blur-3xl" />
        <div className="pointer-events-none absolute -right-32 -bottom-48 size-[480px] rounded-full bg-[var(--s1)]/15 blur-3xl" />
        <div className="relative flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-lg bg-brand-600 text-white">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="currentColor" aria-hidden>
              <path d="M3 11.5 12 3l9 8.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
            </svg>
          </span>
          <span className="text-lg font-bold text-fg">RealtyVA</span>
        </div>
        <div className="relative max-w-md">
          <h1 className="text-4xl leading-tight font-bold tracking-tight text-fg">Run the whole platform from one place.</h1>
          <p className="mt-4 text-fg-muted">Brokerages, agents, billing, integrations, SMS and the AI assistant — with the controls to act on them.</p>
          <div className="mt-10 grid grid-cols-3 gap-3">
            {[
              ['MRR', money(currentMrr)],
              ['Brokerages', String(organizations.length)],
              ['Leads / mo', compact(48_210)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-line bg-surface-2/70 p-4 backdrop-blur">
                <div className="text-xs text-fg-subtle">{k}</div>
                <div className="mt-1 text-xl font-bold text-fg">{v}</div>
              </div>
            ))}
          </div>
        </div>
        <p className="relative text-xs text-fg-subtle">Internal tool · access is logged and audited.</p>
      </div>

      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="anim-rise w-full max-w-sm">
          <div className="mb-8">
            <span className="mb-5 flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">{step === 'password' ? <Lock size={20} /> : <ShieldCheck size={20} />}</span>
            <h2 className="text-2xl font-bold tracking-tight text-fg">{step === 'password' ? 'Admin sign in' : 'Two-factor check'}</h2>
            <p className="mt-1.5 text-sm text-fg-muted">{step === 'password' ? 'Use your RealtyVA staff account.' : `Enter the code from your authenticator for ${email}.`}</p>
          </div>

          {step === 'password' ? (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-[13px] font-medium text-fg-body">Email</label>
                <Input icon={<Mail size={15} />} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" className="h-10" />
              </div>
              <div>
                <div className="mb-1.5 flex justify-between">
                  <label className="text-[13px] font-medium text-fg-body">Password</label>
                  <button type="button" className="text-[13px] text-brand-ink hover:underline">
                    Forgot?
                  </button>
                </div>
                <div className="relative">
                  <Input icon={<KeyRound size={15} />} type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className="h-10 pr-9" />
                  <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute top-1/2 right-3 -translate-y-1/2 text-fg-subtle hover:text-fg">
                    {show ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label className="mb-1.5 block text-[13px] font-medium text-fg-body">6-digit code</label>
              <input
                autoFocus
                inputMode="numeric"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                placeholder="••••••"
                className="h-12 w-full rounded-lg border border-line bg-surface-2 text-center text-2xl tracking-[0.5em] text-fg outline-none focus:border-brand-500 tnum"
              />
              <p className="mt-2 text-xs text-fg-subtle">Demo: any 6 digits work.</p>
            </div>
          )}

          {err && <p className="mt-3 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">{err}</p>}

          <Button type="submit" variant="primary" loading={busy} className="mt-6 h-10 w-full">
            {step === 'password' ? 'Continue' : 'Verify and sign in'}
          </Button>
          {step === 'otp' && (
            <button type="button" onClick={() => setStep('password')} className="mt-3 w-full text-center text-[13px] text-fg-muted hover:text-fg">
              Back
            </button>
          )}
          <p className="mt-8 text-center text-xs text-fg-subtle">Demo build · sample data only</p>
        </form>
      </div>
    </div>
  );
};
