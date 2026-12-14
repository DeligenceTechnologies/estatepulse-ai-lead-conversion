import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

/**
 * A code chunk the page asked for is gone: a new version was deployed while
 * this tab was open, so its file names changed. Reloading gets the new ones.
 */
export const isStaleChunkError = (error: unknown): boolean =>
  /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk [\w-]+ failed|error loading dynamically imported/i.test(
    error instanceof Error ? `${error.name} ${error.message}` : String(error),
  );

interface Props {
  /** When this changes (the page the user moves to), a page that failed is tried again. */
  resetKey?: unknown;
  /** `page`: fills the screen (nothing else could render); `view`: one page inside the app, the sidebar still works. */
  variant?: 'page' | 'view';
  children: React.ReactNode;
}

interface State {
  error: unknown;
}

/**
 * Catches a render error below it, so one broken page shows a message and a
 * Reload button instead of a blank screen. The rest of the app keeps working:
 * the boundary in AppShell covers only the page in the middle.
 */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error ?? new Error('Unknown error') };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isStaleChunkError(error);
    const page = this.props.variant === 'page';
    return (
      <div
        role="alert"
        className={`${page ? 'min-h-screen bg-slate-950' : 'min-h-[60vh]'} flex items-center justify-center p-6`}
      >
        <div className="max-w-md w-full bg-slate-900/90 border border-slate-800 rounded-2xl p-6 text-center space-y-4 shadow-xl">
          <div className="mx-auto w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center">
            {stale ? <RefreshCw className="w-5 h-5 text-amber-300" /> : <AlertTriangle className="w-5 h-5 text-amber-300" />}
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold text-white">{stale ? 'A new version of RealtyVA is out' : 'Something went wrong'}</h2>
            <p className="text-sm text-slate-400">
              {stale
                ? 'Reload the page to get it. Nothing you saved is lost.'
                : 'This page hit an error. Reloading usually fixes it, and nothing you saved is lost. If it keeps happening, tell us what you were doing.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <RefreshCw className="w-4 h-4" />
            Reload
          </button>
        </div>
      </div>
    );
  }
}
