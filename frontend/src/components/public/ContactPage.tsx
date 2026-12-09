import React, { useEffect } from 'react';
import { ContactSection } from './landing/ContactSection';
import { LandingShell } from './landing/LandingShell';

/** /contact, open to everyone: book a demo or send the team a message. */
export const ContactPage: React.FC = () => {
  // The router keeps the previous page's scroll position; this page opens at its top.
  useEffect(() => {
    window.scrollTo(0, 0);
    const previous = document.title;
    document.title = 'Contact us · RealtyVA';
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <LandingShell>
      <main className="lp-wrap lp-contact-page">
        <div className="lp-sec-head center">
          <span className="lp-eyebrow">Contact us</span>
          <h1 className="lp-h2">
            Talk to the <em>RealtyVA team.</em>
          </h1>
          <p className="lp-lede">Book a demo, ask about pricing, or tell us what your team needs.</p>
        </div>
        <ContactSection page />
      </main>
    </LandingShell>
  );
};
