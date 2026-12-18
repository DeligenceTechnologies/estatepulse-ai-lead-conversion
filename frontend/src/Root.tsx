import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { CheckEmailPage } from './components/auth/CheckEmailPage';
import { ForgotPasswordPage } from './components/auth/ForgotPasswordPage';
import { LoginPage } from './components/auth/LoginPage';
import { ResetPasswordPage } from './components/auth/ResetPasswordPage';
import { RequireAuth } from './components/auth/RequireAuth';
import { SignupPage } from './components/auth/SignupPage';
import { VerifyEmailPage } from './components/auth/VerifyEmailPage';
import { LandingPage } from './components/public/LandingPage';
import { ContactPage } from './components/public/ContactPage';
import { NotFoundPage } from './components/public/NotFoundPage';
import { PageLoader } from './components/common/PageLoader';
import { isAppPath } from './context/appViews';
import { PrivacyPage } from './components/public/PrivacyPage';
import { TermsPage } from './components/public/TermsPage';
import { useAuth } from './context/AuthContext';

/**
 * The signed-in app (owner or agent shell, with the assistant), loaded only once
 * someone is signed in. The public pages never download it, which keeps the home
 * page's first load small. The full-screen loader shows while it downloads, as
 * while RequireAuth waits for the session.
 */
const RoleShell = React.lazy(() => import('./RoleShell'));
const BillingSuccessPage = React.lazy(() =>
  import('./components/billing/BillingReturnPage').then((m) => ({ default: m.BillingSuccessPage })),
);
const BillingCancelPage = React.lazy(() =>
  import('./components/billing/BillingReturnPage').then((m) => ({ default: m.BillingCancelPage })),
);
const SlackLinkPage = React.lazy(() => import('./components/slack/SlackLinkPage').then((m) => ({ default: m.SlackLinkPage })));
/** The product guide: long, with its own styles, so the home page does not download it. */
const GuidePage = React.lazy(() => import('./components/public/guide/GuidePage').then((m) => ({ default: m.GuidePage })));

const Lazy: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <React.Suspense fallback={<PageLoader fullScreen />}>{children}</React.Suspense>
);

/**
 * `/` is the one path with two answers: the public landing page for a visitor,
 * and the application for someone signed in.
 *
 * Done here rather than by moving the app to `/app` because `/` is already the
 * post-login target both auth pages navigate to — so neither of them, nor the
 * `from` redirect in RequireAuth, needs to know this page exists.
 *
 * 'loading' shows the loader, exactly as RequireAuth does: showing the landing
 * page for the moment it takes /me to answer would flash marketing copy at a
 * user who is already signed in.
 *
 * Signed in, it redirects to /assistant, the home page of both shells, before
 * either shell mounts. That page sends anyone who cannot use the assistant (it
 * is off on this server, or not in the office's plan) on to /dashboard.
 * Rendering the shell here and letting it redirect itself mounted the whole app
 * twice, because `/` and `*` are different route elements: every
 * boot request (dashboard, agents, leads) went out once per mount. The query
 * string goes along for the Calendly fallback's `?calendly=` boot signal, which
 * AppContext reads at /dashboard, so a `/` with a query string still goes there.
 */
const Home: React.FC = () => {
  const { status } = useAuth();
  const { search } = useLocation();
  if (status === 'loading') return <PageLoader fullScreen />;
  if (status !== 'authed') return <LandingPage />;
  return <Navigate to={{ pathname: search ? '/dashboard' : '/assistant', search }} replace />;
};

/**
 * Every path not listed in Root. A section of the app (/dashboard, /leads, ...)
 * goes to the role's shell, behind sign-in. Any other path shows "Page not
 * found" to a signed-out visitor instead of the sign-in form: a login page
 * answering every made-up URL is a phishing pattern to Google Safe Browsing.
 * Signed in, unknown paths still go to the shell, which opens its home view.
 */
const AppOrNotFound: React.FC = () => {
  const { status } = useAuth();
  const { pathname } = useLocation();
  if (status === 'loading') return <PageLoader fullScreen />;
  if (status !== 'authed' && !isAppPath(pathname)) return <NotFoundPage />;
  return (
    <RequireAuth>
      <Lazy>
        <RoleShell />
      </Lazy>
    </RequireAuth>
  );
};

/**
 * These routes decide only the auth boundary. Section paths (/dashboard,
 * /leads, ...) all fall through `*` to the role's shell, which maps the path to
 * a view itself: AppContext's activeView for an owner, AgentApp for an agent.
 *
 * /terms, /privacy, /contact and /guide are listed so they stay out of `*`, which would show a
 * visitor "Page not found". They render for everyone, signed in or not.
 */
export const Root: React.FC = () => (
  <Routes>
    <Route path="/" element={<Home />} />
    <Route path="/login" element={<LoginPage />} />
    <Route path="/signup" element={<SignupPage />} />
    <Route path="/forgot-password" element={<ForgotPasswordPage />} />
    <Route path="/reset-password" element={<ResetPasswordPage />} />
    <Route path="/check-email" element={<CheckEmailPage />} />
    <Route path="/verify-email" element={<VerifyEmailPage />} />
    <Route path="/terms" element={<TermsPage />} />
    <Route path="/privacy" element={<PrivacyPage />} />
    <Route path="/contact" element={<ContactPage />} />
    <Route
      path="/guide"
      element={
        <React.Suspense fallback={<PageLoader fullScreen />}>
          <GuidePage />
        </React.Suspense>
      }
    />
    {/* Where Stripe Checkout returns to. Signed in, but outside the shells: no sidebar mid-checkout. */}
    <Route
      path="/billing/success"
      element={
        <RequireAuth>
          <Lazy>
            <BillingSuccessPage />
          </Lazy>
        </RequireAuth>
      }
    />
    <Route
      path="/billing/cancel"
      element={
        <RequireAuth>
          <Lazy>
            <BillingCancelPage />
          </Lazy>
        </RequireAuth>
      }
    />
    {/* The "Link my account" button in a Slack DM. Signed in, outside the shells. */}
    <Route
      path="/slack/link"
      element={
        <RequireAuth>
          <Lazy>
            <SlackLinkPage />
          </Lazy>
        </RequireAuth>
      }
    />
    {/* Where Sign in with Slack sends the browser back (via the API's callback). Same page. */}
    <Route
      path="/slack/connect"
      element={
        <RequireAuth>
          <Lazy>
            <SlackLinkPage />
          </Lazy>
        </RequireAuth>
      }
    />
    <Route path="*" element={<AppOrNotFound />} />
  </Routes>
);
