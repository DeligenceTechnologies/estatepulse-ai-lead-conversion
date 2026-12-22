import React, { createContext, useContext, useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Lead } from '../types';
import { apiFetch, getToken } from '../lib/api';
import { LEADS_CHANGED_EVENT } from '../api/client';

import { useAuth } from './AuthContext';
import { isRenamedPath, pathForView, viewForPath, type AppView } from './appViews';

// Moved to ./appViews so the public routes can tell an app path from an unknown one
// without loading this module; re-exported for the screens that import them from here.
export { pathForView, viewForPath, type AppView };


/**
 * App-wide navigation state and the lead lookup the shared lead modal uses. Every screen reads its
 * own data from the API; nothing here is sample data.
 */
interface AppContextType {
  activeView: AppView;
  setActiveView: (view: AppView) => void;
  selectedLeadId: string | null;
  setSelectedLeadId: (id: string | null) => void;
  /**
   * A lead source the user asked to look at from somewhere else — connecting one
   * on Integrations, say. Navigation only, never demo data: Lead Sources opens
   * it and clears the handoff, so nothing here can outlive the jump.
   */
  focusLeadSourceId: string | null;
  setFocusLeadSourceId: (id: string | null) => void;

  /**
   * Leads the Leads view is rendering, registered so the shared detail modal can
   * resolve them by id. They arrive already shaped as `Lead` because nothing
   * under src/context/ may import the api client — see src/api/client.ts.
   *
   * Deliberately NOT persisted to localStorage: the backend owns these records,
   * so a stale copy must never outlive the fetch that produced it.
   */
  registerExternalLeads: (leads: Lead[]) => void;
  /** A lead by id, from /api/leads and the Leads view. Use instead of leads.find(). */
  findLead: (id: string | null) => Lead | undefined;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // A head start from the signed-in user's last visit, replaced as soon as /api/leads answers.
  const [leads, setLeads] = useState<Lead[]>(() => {
    if (!getToken()) return [];
    try {
      const saved = JSON.parse(localStorage.getItem('ep_leads') ?? '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });

  const location = useLocation();
  const navigate = useNavigate();
  // Derived from the URL, so refresh, back/forward and shared links all land on
  // the same section. An unknown path shows the dashboard until the effect
  // below rewrites it.
  const activeView: AppView = viewForPath(location.pathname) ?? 'dashboard';
  const setActiveView = (view: AppView) => {
    if (view !== activeView) navigate(pathForView(view));
  };
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);

  // `/leads?lead=<id>`, the link in the "lead assigned" email: open that lead,
  // then drop the parameter so closing the dossier does not reopen it.
  useEffect(() => {
    const leadId = new URLSearchParams(location.search).get('lead');
    if (!leadId) return;
    setSelectedLeadId(leadId);
    navigate({ pathname: location.pathname }, { replace: true });
  }, [location.search]);
  const [focusLeadSourceId, setFocusLeadSourceId] = useState<string | null>(null);
  const [externalLeads, setExternalLeads] = useState<Record<string, Lead>>({});

  useEffect(() => {
    const view = viewForPath(location.pathname);
    if (!view) {
      navigate(pathForView('dashboard'), { replace: true });
    } else if (isRenamedPath(location.pathname)) {
      navigate({ pathname: pathForView(view), search: location.search }, { replace: true });
    }
  }, [location.pathname]);

  // Load the logged-in organization's leads from the backend,
  // and again whenever a screen reports the list changed (an assignment, an approved import).
  // Only with lead.view (the route needs it): the server sends the leads this person may see.
  const canReadLeads = useAuth().can('lead.view');
  useEffect(() => {
    if (!getToken() || !canReadLeads) return;
    const load = () =>
      apiFetch<{ leads: Lead[] }>('/leads', { auth: true })
        .then((d) => { if (Array.isArray(d.leads)) setLeads(d.leads); })
        .catch(() => { /* backend unreachable — keep whatever is cached */ });
    void load();
    window.addEventListener(LEADS_CHANGED_EVENT, load);
    return () => window.removeEventListener(LEADS_CHANGED_EVENT, load);
  }, [canReadLeads]);

  // Persistence to local storage, only while signed in: sign-out clears this copy
  // (lib/accountCache), and a load still in flight must not write it back.
  const persist = (key: string, value: unknown) => {
    if (!getToken()) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage off or full: the copy is only a head start */
    }
  };

  useEffect(() => persist('ep_leads', leads), [leads]);

  const registerExternalLeads = (incoming: Lead[]) => {
    setExternalLeads(prev => {
      const next: Record<string, Lead> = {};
      for (const l of incoming) next[l.id] = l;
      // The Leads view re-registers on every poll; bail out when nothing moved so
      // a 5-second refresh does not re-render the whole app.
      const sameSize = Object.keys(prev).length === incoming.length;
      if (sameSize && incoming.every(l => prev[l.id] && prev[l.id].updatedAt === l.updatedAt)) return prev;
      return next;
    });
  };

  /**
   * The same database lead can be here twice: in `leads`, loaded from
   * /api/leads (PortalLeadsController), and in `externalLeads`, registered by
   * the pipeline from /api/v1/leads. Only the pipeline's copy knows who the lead
   * is assigned to, so that is layered on top of the first.
   */
  const findLead = (id: string | null) => {
    if (!id) return undefined;
    const stored = leads.find(l => l.id === id);
    const piped = externalLeads[id];
    if (stored && piped) {
      // The pipeline's copy is the fresher read of the assignment, the lead's time zone and its
      // review hold — /api/leads does not carry the review fields at all.
      return {
        ...stored,
        assignedAgentId: piped.assignedAgentId,
        assignedAgentName: piped.assignedAgentName,
        timezone: piped.timezone ?? stored.timezone,
        needsReview: piped.needsReview,
        reviewReasons: piped.reviewReasons,
      };
    }
    return stored ?? piped;
  };

  // A lead picked on a screen that could not show it (it was not loaded there) must not pop up on
  // the next screen once that one loads it. Screens open leads they do not hold with useOpenLead.
  useEffect(() => {
    if (!selectedLeadId || findLead(selectedLeadId)) return;
    const dangling = selectedLeadId;
    setSelectedLeadId((id) => (id === dangling ? null : id));
    // Only on a change of screen: a lead picked here may still be loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView]);

  return (
    <AppContext.Provider
      value={{
        activeView,
        setActiveView,
        selectedLeadId,
        setSelectedLeadId,
        focusLeadSourceId,
        setFocusLeadSourceId,
        registerExternalLeads,
        findLead,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
