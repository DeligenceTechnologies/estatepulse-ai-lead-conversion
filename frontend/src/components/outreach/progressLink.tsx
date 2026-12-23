import React from 'react';

/**
 * A launch toast's message with "See progress in Outreach" after it, when a launch was made and the
 * person may open that page. Toasts render outside the router (main.tsx), so a <Link> cannot work
 * there: the caller passes its own navigate.
 */
export function withProgressLink(message: string, go: (() => void) | null): React.ReactNode {
  if (!go) return message;
  return (
    <span>
      {message}{' '}
      <button type="button" onClick={go} className="underline font-semibold cursor-pointer">
        See progress in Outreach
      </button>
    </span>
  );
}
