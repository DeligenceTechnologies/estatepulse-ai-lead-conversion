import React from 'react';
import { Loader2 } from 'lucide-react';

/**
 * A small note beside a control that saves the moment it is clicked, so it is not mistaken for one
 * that waits for a Save button. While that save is running, pass `saving` (what is happening, such
 * as "Turning on…"): a save that updates the AI assistant takes a few seconds, and the click must
 * never look as if nothing happened.
 */
export const SavesRightAway: React.FC<{ className?: string; saving?: string | null }> = ({ className = '', saving }) =>
  saving ? (
    <span role="status" className={`inline-flex items-center gap-1 text-2xs font-normal text-emerald-300 whitespace-nowrap ${className}`}>
      <Loader2 className="w-3 h-3 animate-spin" />
      {saving}
    </span>
  ) : (
    <span className={`text-2xs font-normal text-slate-500 whitespace-nowrap ${className}`}>Saves right away</span>
  );
