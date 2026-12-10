import React from 'react';
import App from './App';
import { AgentApp } from './components/agent/AgentApp';
import { AssistantProvider } from './components/assistant/AssistantProvider';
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
 *
 * Its own module so Root can load it lazily: the public pages (home, sign-in,
 * legal) then never download the signed-in app.
 */
const RoleShell: React.FC = () => {
  const { role } = useAuth();
  // One assistant chat for the whole signed-in app: its home page and the bar on every other page share it.
  return <AssistantProvider>{role === 'agent' ? <AgentApp /> : <App />}</AssistantProvider>;
};

export default RoleShell;
