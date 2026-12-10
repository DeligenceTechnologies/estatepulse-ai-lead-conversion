import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { LandingShell } from './landing/LandingShell';

/**
 * Any address that is not a public page or a section of the app, for a
 * signed-out visitor. It used to send them to the sign-in form, so every
 * made-up URL answered with a login page.
 *
 * The host still answers 200 (it serves index.html for every path), so this
 * marks itself noindex: Google's documented signal for a 404 in a
 * single-page app.
 */
export const NotFoundPage: React.FC = () => {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Page not found · RealtyVA';
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex';
    document.head.appendChild(robots);
    window.scrollTo(0, 0);
    return () => {
      document.title = previousTitle;
      robots.remove();
    };
  }, []);

  return (
    <LandingShell>
      <main className="lp-wrap lp-legal">
        <div className="lp-legal-head">
          <span className="lp-eyebrow">404</span>
          <h1 className="lp-h2">Page not found</h1>
          <p className="lp-lede">There is no page at this address. Check the link, or go back to the RealtyVA home page.</p>
          <p style={{ marginTop: 28 }}>
            <Link className="lp-btn lp-btn-primary" to="/">
              Go to the home page
            </Link>
          </p>
        </div>
      </main>
    </LandingShell>
  );
};
