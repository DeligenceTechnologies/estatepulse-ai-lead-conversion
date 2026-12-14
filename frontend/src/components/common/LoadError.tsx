import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from './Button';

interface LoadErrorProps {
  /** Why it failed, worded for the person: messageFor(error), or useLiveQuery's `error` over a friendly() fetcher. */
  message: string;
  /** The first line, e.g. "Couldn't load your calls". */
  title?: string;
  /** Tries the read again. Without it there is no button. */
  onRetry?: () => void;
  /** A retry is in flight: the button spins and waits. */
  retrying?: boolean;
  /** 'block' stands in for a list or panel that has nothing to show; 'inline' is a slim bar above content. */
  variant?: 'block' | 'inline';
  className?: string;
}

/**
 * What a screen shows in place of its data when the read failed and there is nothing to show:
 * the reason and a Retry, never an empty state ("No calls yet") or zeros that look like real data.
 */
export const LoadError: React.FC<LoadErrorProps> = ({
  message,
  title = "Couldn't load this",
  onRetry,
  retrying = false,
  variant = 'block',
  className = '',
}) => {
  const retry = onRetry && (
    <Button variant="danger-soft" size="sm" onClick={onRetry} loading={retrying} icon={<RefreshCw />}>
      Retry
    </Button>
  );

  if (variant === 'inline') {
    return (
      <div role="alert" className={`bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2.5 ${className}`}>
        <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
        <div className="text-xs text-rose-200 leading-relaxed flex-1">
          <span className="font-semibold text-rose-100">{title}.</span> {message}
        </div>
        {retry}
      </div>
    );
  }

  return (
    <div role="alert" className={`bg-rose-500/5 border border-rose-500/25 rounded-xl p-6 text-center space-y-3 ${className}`}>
      <AlertTriangle className="w-5 h-5 text-rose-400 mx-auto" />
      <div className="space-y-1">
        <p className="text-xs font-semibold text-rose-100">{title}</p>
        <p className="text-xs text-rose-200/90 leading-relaxed max-w-md mx-auto">{message}</p>
      </div>
      {retry && <div className="flex justify-center">{retry}</div>}
    </div>
  );
};
