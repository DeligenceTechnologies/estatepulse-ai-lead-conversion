import {Loader2, Lock, ShieldAlert, WifiOff} from 'lucide-react';
import {Button} from '@/components/ui';
import {WEBSITE_LOGIN_URL, WEBSITE_URL} from '@/lib/api';
import {useApp} from '@/lib/app';
import {BrandLogo} from '@/components/brand/BrandLogo';

/**
 * What shows before the console: there is no sign-in form here. Staff sign in on the RealtyVA
 * website, which sends admins on to this app.
 */
export const Login = () => {
  const {status, error, retry, signOut} = useApp();

  const view =
    status === 'forbidden'
      ? {
          icon: <ShieldAlert size={20} />,
          title: 'Staff only',
          body: 'This account is not a RealtyVA admin. Sign in with your staff account, or go back to RealtyVA.',
          actions: (
            <>
              <Button variant="primary" className="h-10 w-full" onClick={signOut}>
                Sign in with another account
              </Button>
              <a href={WEBSITE_URL} className="mt-3 block text-center text-[13px] text-fg-muted hover:text-fg">
                Back to RealtyVA
              </a>
            </>
          ),
        }
      : status === 'error'
        ? {
            icon: <WifiOff size={20} />,
            title: "Couldn't reach RealtyVA",
            body: error ?? 'The server did not answer.',
            actions: (
              <Button variant="primary" className="h-10 w-full" onClick={retry}>
                Try again
              </Button>
            ),
          }
        : status === 'anon'
          ? {
              icon: <Lock size={20} />,
              title: 'Sign in on RealtyVA',
              body: 'Taking you to the sign-in page…',
              actions: (
                <a href={WEBSITE_LOGIN_URL} className="block text-center text-[13px] text-brand-ink hover:underline">
                  Open the sign-in page
                </a>
              ),
            }
          : {icon: <Loader2 size={20} className="animate-spin" />, title: 'Checking your session…', body: 'One moment.', actions: null};

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="anim-rise w-full max-w-sm">
        <BrandLogo className="mb-8 h-9 w-auto" />
        <span className="mb-5 flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">{view.icon}</span>
        <h2 className="text-2xl font-bold tracking-tight text-fg">{view.title}</h2>
        <p className="mt-1.5 mb-6 text-sm text-fg-muted">{view.body}</p>
        {view.actions}
        <p className="mt-8 text-center text-xs text-fg-subtle">RealtyVA admin · access is logged and audited.</p>
      </div>
    </div>
  );
};
