import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import App from './App';
import { AgentApp } from './components/agent/AgentApp';
import { AssistantProvider } from './components/assistant/AssistantProvider';
import { CheckEmailPage } from './components/auth/CheckEmailPage';
import { ForgotPasswordPage } from './components/auth/ForgotPasswordPage';
import { LoginPage } from './components/auth/LoginPage';
import { ResetPasswordPage } from './components/auth/ResetPasswordPage';
import { RequireAuth } from './components/auth/RequireAuth';
import { SignupPage } from './components/auth/SignupPage';
import { VerifyEmailPage } from './components/auth/VerifyEmailPage';
import { LandingPage } from './components/public/LandingPage';
import { PrivacyPage } from './components/public/PrivacyPage';
import { TermsPage } from './components/public/TermsPage';
import { BillingCancelPage, BillingSuccessPage } from './components/billing/BillingReturnPage';
import { SlackLinkPage } from './components/slack/SlackLinkPage';
import { useAuth } from './context/AuthContext';

/**
 * Which application a signed-in person gets.
 *
 * An agent gets their own shell rather than the owner's with pieces hidden: the
 * owner's sidebar is a list of things an agent may not do, so subtracting from
 * it would leave every future view one forgotten check away from leaking. App
 * itself is untouched, which is what makes the owner experience provably
 * unchanged by this split.
 *
 * Role comes from AuthContext, which reads it from GET /api/auth/me on every
 * restore — never from anything the browser stores.
 */
const RoleShell: React.FC = () => {
  const { role } = useAuth();
  // One assistant chat for the whole signed-in app: its home page and the bar on every other page share it.
  return <AssistantProvider>{role === 'agent' ? <AgentApp /> : <App />}</AssistantProvider>;
};

/**
 * `/` is the one path with two answers: the public landing page for a visitor,
 * and the application for someone signed in.
 *
 * Done here rather than by moving the app to `/app` because `/` is already the
 * post-login target both auth pages navigate to — so neither of them, nor the
 * `from` redirect in RequireAuth, needs to know this page exists.
 *
 * 'loading' renders nothing on purpose, exactly as RequireAuth does: showing the
 * landing page for the moment it takes /me to answer would flash marketing copy
 * at a user who is already signed in.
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
  if (status === 'loading') return null;
  if (status !== 'authed') return <LandingPage />;
  return <Navigate to={{ pathname: search ? '/dashboard' : '/assistant', search }} replace />;
};

/**
 * These routes decide only the auth boundary. Section paths (/dashboard,
 * /leads, ...) all fall through `*` to the role's shell, which maps the path to
 * a view itself: AppContext's activeView for an owner, AgentApp for an agent.
 *
 * /terms and /privacy are listed so they stay out of `*`, which would send a
 * visitor to /login. They render for everyone, signed in or not.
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
    {/* Where Stripe Checkout returns to. Signed in, but outside the shells: no sidebar mid-checkout. */}
    <Route
      path="/billing/success"
      element={
        <RequireAuth>
          <BillingSuccessPage />
        </RequireAuth>
      }
    />
    <Route
      path="/billing/cancel"
      element={
        <RequireAuth>
          <BillingCancelPage />
        </RequireAuth>
      }
    />
    {/* The "Link my account" button in a Slack DM. Signed in, outside the shells. */}
    <Route
      path="/slack/link"
      element={
        <RequireAuth>
          <SlackLinkPage />
        </RequireAuth>
      }
    />
    <Route
      path="*"
      element={
        <RequireAuth>
          <RoleShell />
        </RequireAuth>
      }
    />
  </Routes>
);
