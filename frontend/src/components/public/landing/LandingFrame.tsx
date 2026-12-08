import React from 'react';

/**
 * A browser window around product footage: three dots and the app URL. Used for
 * the product clips and for the screenshots. `frameRef` lets a caller animate it.
 */
export const LandingFrame: React.FC<{
  path: string;
  children: React.ReactNode;
  className?: string;
  frameRef?: React.Ref<HTMLDivElement>;
}> = ({ path, children, className = '', frameRef }) => (
  <div ref={frameRef} className={`lp-frame ${className}`}>
    <div className="lp-frame-bar">
      <i />
      <i />
      <i />
      <span className="url">app.realtyva.ai{path}</span>
    </div>
    {children}
  </div>
);
