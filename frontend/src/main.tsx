import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router-dom';
import {ToastContainer} from 'react-toastify';
import {ErrorBoundary} from './components/common/ErrorBoundary.tsx';
import {AuthProvider} from './context/AuthContext.tsx';
import {Root} from './Root.tsx';
import {SiteVisitTracker} from './lib/siteVisit';
import {useTheme} from './lib/theme';
import './index.css';

/** Toasts follow the light/dark setting (their colours come from theme.css). */
function ThemedToasts() {
  const [theme] = useTheme();
  return <ToastContainer theme={theme} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary variant="page">
      <BrowserRouter>
        <AuthProvider>
          {/* Counts page views for the admin console's Site activity (no cookie). */}
          <SiteVisitTracker />
          <Root />
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
    <ThemedToasts />
  </StrictMode>,
);
