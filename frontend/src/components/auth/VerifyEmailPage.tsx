import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { isTransient, messageFor } from '../../lib/api';
import { Button } from '../common/Button';
import { AuthLayout, FormError } from './AuthLayout';

/**
 * Where the verification email lands. The token is read once and dropped from
 * the address bar; a successful check signs the owner in. When the tab they
 * signed up in is still open on "Check your email", the app opens there and this
 * tab says so; otherwise the app opens here.
 */
export const VerifyEmailPage: React.FC = () => {
  const { verifyEmail } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [token] = useState(() => params.get('token') ?? '');
  const [error, setError] = useState<string | null>(null);
  // The request failed on the way (no connection, a server error), not because of the link: it can be tried again.
  const [canRetry, setCanRetry] = useState(false);
  const [handedOff, setHandedOff] = useState(false);
  // The link is single use: StrictMode's second effect run must not spend it again.
  const started = useRef(false);

  const confirmEmail = (): void => {
    setError(null);
    setCanRetry(false);
    verifyEmail(token)
      .then(({ handedOff: elsewhere }) => {
        if (!elsewhere) {
          navigate('/', { replace: true });
          return;
        }
        setHandedOff(true);
        // Only works where the browser allows a page to close its own tab; the message below covers the rest.
        window.close();
      })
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

  if (handedOff) {
    return (
      <AuthLayout
        title="Email confirmed"
        subtitle="You are signed in."
        footer={
          <button
            type="button"
            onClick={() => navigate('/', { replace: true })}
            className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
          >
            Open the app in this tab instead
          </button>
        }
      >
        <div className="flex items-start gap-3 text-sm text-slate-300">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <p>
            Your account is active. RealtyVA has opened in the tab where you signed up — switch back to it to carry on.
            You can close this tab.
          </p>
        </div>
      </AuthLayout>
    );
  }

  if (!error) {
    return (
      <AuthLayout title="Confirming your email" subtitle="This takes a moment." footer={null}>
        <div className="flex justify-center py-6" aria-busy="true">
          <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
        </div>
      </AuthLayout>
    );
  }

  if (canRetry) {
    return (
      <AuthLayout
        title="Confirming your email"
        subtitle="We couldn't confirm your email just now."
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
      subtitle="This confirmation link cannot be used."
      footer={
        <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
          Back to sign in
        </Link>
      }
    >
      <FormError message={error} />
      <p className="text-sm text-slate-400">
        Links work once and expire after 24 hours. If you already confirmed, just sign in.{' '}
        <Link to="/check-email" className="text-emerald-400 hover:text-emerald-300 font-medium">
          Send a new link
        </Link>
      </p>
    </AuthLayout>
  );
};
