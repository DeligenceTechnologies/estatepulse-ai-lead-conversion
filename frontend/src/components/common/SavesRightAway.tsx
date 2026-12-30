import React from 'react';

/**
 * A small note beside a control that saves the moment it is clicked, so it is not mistaken for one
 * that waits for a Save button.
 */
export const SavesRightAway: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span className={`text-2xs font-normal text-slate-500 whitespace-nowrap ${className}`}>Saves right away</span>
);
