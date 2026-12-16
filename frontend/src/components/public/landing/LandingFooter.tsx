import React from 'react';
import { Link } from 'react-router-dom';
import { LEGAL_ENTITY } from '../../../content/legal';
import { BrandLogo } from '../../common/BrandLogo';

/**
 * Every link goes somewhere that exists: real routes and sections of the home
 * page. Section links carry the `/` so they also work from /terms and /privacy;
 * the home page scrolls to the hash itself. No social links — they would be
 * dead ends.
 */
const COLUMNS: Array<{ heading: string; links: Array<{ to: string; label: string }> }> = [
  {
    heading: 'Product',
    links: [
      { to: '/#problem', label: 'Why RealtyVA' },
      { to: '/#how-it-works', label: 'How it works' },
      { to: '/#follow-up', label: 'AI lead follow-up' },
      { to: '/#assistant', label: 'Ask RealtyVA' },
      { to: '/#memory', label: 'Memory' },
      { to: '/#safety', label: 'Safety and control' },
      { to: '/#integrations', label: 'Integrations' },
      { to: '/#faq', label: 'FAQ' },
      { to: '/guide', label: 'Product guide' },
    ],
  },
  {
    heading: 'Account',
    links: [
      { to: '/signup', label: 'Create your organization' },
      { to: '/login', label: 'Sign in' },
    ],
  },
  {
    heading: 'Talk to us',
    links: [
      { to: '/#try-call', label: 'Experience AI Agent' },
      { to: '/contact', label: 'Book a demo' },
      { to: '/contact', label: 'Contact us' },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { to: '/terms', label: 'Terms & Conditions' },
      { to: '/privacy', label: 'Privacy Policy' },
    ],
  },
];

/** Shared by the home page and the legal pages. */
export const LandingFooter: React.FC = () => (
  <footer className="lp-footer">
    <div className="lp-wrap">
      <div className="lp-foot-top">
        <div className="lp-foot-brand">
          {/* The full logo carries the tagline, so there is no separate one here. */}
          <Link className="lp-foot-logo" to="/#top" aria-label="RealtyVA home">
            <BrandLogo variant="full" alt="" />
          </Link>
          <p className="lp-foot-about">
            The AI assistant for real estate teams. It texts and calls every new lead within minutes, inside their
            own calling hours, and books the meeting with your agent. Then your team can ask it about any lead and
            approve what it suggests.
          </p>
        </div>

        <div className="lp-foot-cols">
          {COLUMNS.map((col) => (
            <nav key={col.heading} className="lp-foot-col" aria-label={col.heading}>
              <h3>{col.heading}</h3>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    <Link to={l.to}>{l.label}</Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>

      <div className="lp-foot-bottom">
        {/* Who runs the site, stated plainly: the demo and contact links go to the company's own addresses. */}
        <p>
          © {new Date().getFullYear()} {LEGAL_ENTITY.companyName}. {LEGAL_ENTITY.productName} is a product of{' '}
          {LEGAL_ENTITY.companyName}. All rights reserved.
        </p>
        <p>
          {LEGAL_ENTITY.postalAddress} · Contact: <a href={`mailto:${LEGAL_ENTITY.contactEmail}`}>{LEGAL_ENTITY.contactEmail}</a>
        </p>
      </div>
    </div>
  </footer>
);
