/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Navigate } from 'react-router-dom';
import { AppProvider, pathForView, useApp, type AppView } from './context/AppContext';
import { useAuth } from './context/AuthContext';
import { canOpenView, firstOpenView } from './lib/access';
import { useAppNav } from './components/layout/Sidebar';
import { AppShell } from './components/layout/AppShell';

// Views.
import { AssistantHome } from './components/assistant/AssistantHome';
import { DashboardView } from './components/views/DashboardView';
import { LeadsView } from './components/views/LeadsView';
import { AgentsView } from './components/views/AgentsView';
import { IntegrationsView } from './components/views/IntegrationsView';
import { AISettingsView } from './components/views/AISettingsView';
import { ConsentReviewView } from './components/views/ConsentReviewView';
import { ImportReviewView } from './components/views/ImportReviewView';
import { DuplicatesView } from './components/views/DuplicatesView';
import { AppointmentsView } from './components/views/AppointmentsView';
import { CallsView } from './components/views/CallsView';
import { ConversationsView } from './components/views/ConversationsView';
import { FollowUpsView } from './components/views/FollowUpsView';
import { OutreachView } from './components/views/OutreachView';
import { RolesView } from './components/views/RolesView';
import { SettingsView } from './components/views/SettingsView';
import { AiUsageView } from './components/views/AiUsageView';
import { PricingView } from './components/views/PricingView';
import { SupportView } from './components/views/SupportView';
import { AgentAvailability } from './components/agent/AgentAvailability';

// Modals
import { LeadDetailModal } from './components/modals/LeadDetailModal';

const AppContent: React.FC = () => {
  const { activeView, setActiveView } = useApp();
  const { access } = useAuth();
  const navGroups = useAppNav();

  // A page whose API this person may not call (a bookmark, an old link) opens the first page they
  // can use instead of a "no permission" error.
  if (!canOpenView(activeView, access)) {
    return <Navigate to={pathForView(firstOpenView(access))} replace />;
  }

  return (
    <>
      <AppShell groups={navGroups} activeId={activeView} onNavigate={(id) => setActiveView(id as AppView)}>
        {activeView === 'assistant' && <AssistantHome />}
        {activeView === 'dashboard' && <DashboardView />}
        {activeView === 'leads' && <LeadsView />}
        {activeView === 'conversations' && <ConversationsView />}
        {activeView === 'calls' && <CallsView />}
        {activeView === 'appointments' && <AppointmentsView />}
        {activeView === 'outreach' && <OutreachView />}
        {activeView === 'followups' && <FollowUpsView />}
        {activeView === 'agents' && <AgentsView />}
        {activeView === 'roles' && <RolesView />}
        {/* Meetings moved into Settings → Calendar; old links still land there. */}
        {activeView === 'meetings' && <Navigate to="/settings?tab=calendar" replace />}
        {activeView === 'my_availability' && <AgentAvailability />}
        {activeView === 'integrations' && <IntegrationsView />}
        {activeView === 'import_review' && <ImportReviewView />}
        {activeView === 'consent_review' && <ConsentReviewView />}
        {activeView === 'duplicates' && <DuplicatesView />}
        {activeView === 'ai_settings' && <AISettingsView />}
        {activeView === 'settings' && <SettingsView />}
        {/* The free trial (GET /access) and Contact us; Stripe plans come back with subscriptions. */}
        {activeView === 'pricing' && <PricingView />}
        {activeView === 'support' && <SupportView />}
        {activeView === 'ai_usage' && <AiUsageView />}
      </AppShell>

      {/* Global Modals */}
      <LeadDetailModal />
    </>
  );
};

export default function App() {
  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  );
}
