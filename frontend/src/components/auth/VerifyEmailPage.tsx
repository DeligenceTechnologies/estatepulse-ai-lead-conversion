import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, LogIn, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { isTransient, messageFor } from '../../lib/api';
import { Button } from '../common/Button';
import { AuthLayout, FormError } from './AuthLayout';
import type { LoginLocationState } from './LoginPage';

/**
 * Where the verification email lands, always in a new tab. It only verifies the
 * address: no session starts here. This tab says so and sends the owner back to
 * the tab they signed up in, which has meanwhile turned into "Sign in" with their
 * email filled in. Opened on another device, or with that tab closed, they can
 * sign in here instead.
 */
export const VerifyEmailPage: React.FC = () => {
  const { verifyEmail } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [token] = useState(() => params.get('token') ?? '');
  const [error, setError] = useState<string | null>(null);
  // The request failed on the way (no connection, a server error), not because of the link: it can be tried again.
  const [canRetry, setCanRetry] = useState(false);
  const [verified, setVerified] = useState<{ email: string; noticed: boolean } | null>(null);
  // The link is single use: StrictMode's second effect run must not spend it again.
  const started = useRef(false);

  const confirmEmail = (): void => {
    setError(null);
    setCanRetry(false);
    verifyEmail(token)
      .then(setVerified)
      .catch((err) => {
        setCanRetry(isTransient(err));
        setError(messageFor(err));
      });
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    navigate('/verify-email', { replace: true });
    if (!token) {
      setError('This verification link is incomplete. Open it again from the email.');
      return;
    }
    confirmEmail();
    // Runs once: the token is captured on first render and the URL is then cleared.
  }, []);

  useEffect(() => {
    if (!verified) return;
    const previous = document.title;
    document.title = '✓ Email verified · RealtyVA';
    return () => {
      document.title = previous;
    };
  }, [verified]);

  const signInHere = (): void => {
    if (!verified) return;
    navigate('/login', { replace: true, state: { email: verified.email, verified: true } satisfies LoginLocationState });
  };

  if (verified) {
    return (
      <AuthLayout
        title="Email verified"
        subtitle="Your RealtyVA account is active."
        footer={
          verified.noticed ? (
            <button
              type="button"
              onClick={signInHere}
              className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
            >
              Sign in in this tab instead
            </button>
          ) : null
        }
      >
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center mb-4">
            <CheckCircle2 className="w-8 h-8 text-emerald-400" />
          </div>
          <p className="text-sm text-slate-300">
            <span className="font-medium text-slate-100">{verified.email}</span> is verified.
          </p>
          <div className="mt-5 w-full rounded-lg border border-slate-700/70 bg-slate-900/50 px-4 py-3.5 text-left text-sm text-slate-300">
            <p className="font-medium text-slate-100 mb-1">What next?</p>
            {verified.noticed ? (
              <p>
                Go back to the RealtyVA tab where you signed up: it is ready for you to sign in with your password. You
                can close this tab.
              </p>
            ) : (
              <p>
                Go back to the tab where you signed up and sign in there with your email and password. Closed it, or
                opened this email on another device? Sign in here instead.
              </p>
            )}
          </div>
          {!verified.noticed && (
            <div className="mt-5 w-full">
              <Button size="lg" fullWidth icon={<LogIn />} onClick={signInHere}>
                Sign in here
              </Button>
            </div>
          )}
        </div>
      </AuthLayout>
    );
  }

  if (!error) {
    return (
      <AuthLayout title="Verifying your email" subtitle="This takes a moment." footer={null}>
        <div className="flex justify-center py-6" aria-busy="true">
          <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
        </div>
      </AuthLayout>
    );
  }

  if (canRetry) {
    return (
      <AuthLayout
        title="Verifying your email"
        subtitle="We couldn't verify your email just now."
        footer={
          <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
            Back to sign in
          </Link>
        }
      >
        <FormError message={error} />
        <Button size="lg" fullWidth icon={<RefreshCw />} onClick={confirmEmail}>
          Try again
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Link not valid"
      subtitle="This verification link cannot be used."
      footer={
        <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
          Back to sign in
        </Link>
      }
    >
      <FormError message={error} />
      <p className="text-sm text-slate-400">
        Links work once and expire after 24 hours. If you already verified your email, just sign in.{' '}
        <Link to="/check-email" className="text-emerald-400 hover:text-emerald-300 font-medium">
          Send a new link
        </Link>
      </p>
    </AuthLayout>
  );
};
