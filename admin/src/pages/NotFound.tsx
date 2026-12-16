import {Compass} from 'lucide-react';
import {Link} from 'react-router-dom';

export const NotFound = () => (
  <div className="flex flex-col items-center justify-center py-24 text-center">
    <span className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-surface-3 text-fg-subtle">
      <Compass size={26} />
    </span>
    <h1 className="text-2xl font-bold text-fg">Page not found</h1>
    <p className="mt-2 max-w-sm text-sm text-fg-muted">That address doesn’t match any admin page. Use Ctrl K to search, or head back to the dashboard.</p>
    <Link to="/" className="mt-6 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
      Back to dashboard
    </Link>
  </div>
);
