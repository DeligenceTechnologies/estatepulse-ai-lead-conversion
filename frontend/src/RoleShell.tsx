import React from 'react';
import App from './App';
import { AssistantProvider } from './components/assistant/AssistantProvider';

/**
 * The signed-in application: one app for everyone, its sidebar built from the person's permissions
 * (lib/access): an agent sees their own leads on the same pages. There is no separate agent app to switch to:
 * a role given to an agent adds its pages to the same sidebar.
 *
 * Its own module so Root can load it lazily: the public pages (home, sign-in, legal) then never
 * download the signed-in app.
 */
const RoleShell: React.FC = () => (
  // One assistant chat for the whole signed-in app: its home page and the bar on every other page share it.
  <AssistantProvider>
    <App />
  </AssistantProvider>
);

export default RoleShell;
