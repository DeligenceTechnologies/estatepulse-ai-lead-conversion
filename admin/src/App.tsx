import {BrowserRouter, Navigate, Route, Routes} from 'react-router-dom';
import {Shell} from './components/layout/Shell';
import {ToastProvider} from './components/ui';
import {AppProvider, useApp} from './lib/app';
import {Activity} from './pages/Activity';
import {AiUsage} from './pages/AiUsage';
import {AuditLog} from './pages/AuditLog';
import {Billing} from './pages/Billing';
import {Dashboard} from './pages/Dashboard';
import {DemoCalls} from './pages/DemoCalls';
import {Integrations} from './pages/Integrations';
import {LeadDetail} from './pages/LeadDetail';
import {Leads} from './pages/Leads';
import {Login} from './pages/Login';
import {Messaging} from './pages/Messaging';
import {NotFound} from './pages/NotFound';
import {OrganizationDetail} from './pages/OrganizationDetail';
import {Organizations} from './pages/Organizations';
import {Reports} from './pages/Reports';
import {Settings} from './pages/Settings';
import {Support} from './pages/Support';
import {SystemStatus} from './pages/SystemStatus';
import {UserDetail} from './pages/UserDetail';
import {Users} from './pages/Users';

const Gate = () => {
  const {status} = useApp();
  if (status !== 'authed') return <Login />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Dashboard />} />
        <Route path="activity" element={<Activity />} />
        <Route path="demo-calls" element={<DemoCalls />} />
        <Route path="organizations" element={<Organizations />} />
        <Route path="organizations/:id" element={<OrganizationDetail />} />
        <Route path="users" element={<Users />} />
        <Route path="users/:id" element={<UserDetail />} />
        <Route path="leads" element={<Leads />} />
        <Route path="leads/:id" element={<LeadDetail />} />
        <Route path="billing" element={<Billing />} />
        <Route path="integrations" element={<Integrations />} />
        <Route path="messaging" element={<Messaging />} />
        <Route path="ai" element={<AiUsage />} />
        <Route path="system" element={<SystemStatus />} />
        <Route path="support" element={<Support />} />
        <Route path="audit" element={<AuditLog />} />
        <Route path="reports" element={<Reports />} />
        <Route path="settings" element={<Settings />} />
        <Route path="login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
};

export const App = () => (
  <AppProvider>
    <ToastProvider>
      {/* Served at /admin/ on the website's dev server, at / on its own (BASE_URL). */}
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/+$/, '') || undefined}>
        <Gate />
      </BrowserRouter>
    </ToastProvider>
  </AppProvider>
);
