import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Menu, Moon, Sun, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { BrandLogo } from '../../common/BrandLogo';
import { EASE_OUT } from './motion';
import type { LandingLook } from './useLandingLook';

/**
 * Kept short on purpose: the home page is one story read top to bottom, and
 * "How it works" already links down to each step (follow-up, the assistant).
 * The nav holds only what visitors look for directly; the footer links every
 * section. Section links carry the `/` so they work from /terms, /privacy and
 * /contact too; the home page scrolls to the hash itself.
 */
export const NAV_LINKS = [
  { to: '/#how-it-works', label: 'How it works' },
  // The demo call's own section (TryCallSection): the visitor's phone gets the AI agent's call.
  { to: '/#try-call', label: 'Experience AI Agent' },
  { to: '/#integrations', label: 'Integrations' },
  { to: '/#faq', label: 'FAQ' },
  { to: '/guide', label: 'Guide' },
  { to: '/contact', label: 'Contact us' },
];

export const Brand: React.FC = () => (
  <Link className="lp-brand" to="/#top" aria-label="RealtyVA home">
    <BrandLogo variant="compact" className="lp-brand-logo" alt="" />
    {/* On the narrowest phones only the mark fits beside the buttons. */}
    <BrandLogo variant="mark" className="lp-brand-mark" alt="" />
  </Link>
);

interface Props {
  look: LandingLook;
  onToggleLook: () => void;
}

/**
 * Floating pill nav: transparent at the top, frosted once scrolled. Below
 * 1140px the section links fold into a menu. The legal pages are open to
 * signed-in users too, who get a way back into the app instead of Sign in /
 * Start free trial; nothing shows while the session is being restored, so neither
 * set flashes at the wrong person.
 */
export const LandingNav: React.FC<Props> = ({ look, onToggleLook }) => {
  const { status } = useAuth();
  const { pathname, hash } = useLocation();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      const next = window.scrollY > 20;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Any navigation closes the menu; so does Escape.
  useEffect(() => setOpen(false), [pathname, hash]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const toLight = look === 'dark';

  return (
    <header className={`lp-nav ${scrolled || open ? 'is-scrolled' : ''}`}>
      <div className="lp-wrap">
        <div className="lp-nav-pill">
          <Brand />
          <nav className="lp-nav-links" aria-label="Sections">
            {NAV_LINKS.map((l) => (
              <Link key={l.to} to={l.to}>
                {l.label}
              </Link>
            ))}
          </nav>
          <div className="lp-nav-cta">
            <button
              type="button"
              className="lp-icon-btn"
              onClick={onToggleLook}
              aria-label={toLight ? 'Switch to the light theme' : 'Switch to the dark theme'}
              title={toLight ? 'Light theme' : 'Dark theme'}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={look}
                  initial={{ rotate: -90, opacity: 0, scale: 0.6 }}
                  animate={{ rotate: 0, opacity: 1, scale: 1 }}
                  exit={{ rotate: 90, opacity: 0, scale: 0.6 }}
                  transition={{ duration: 0.2 }}
                  style={{ display: 'grid' }}
                >
                  {toLight ? <Sun /> : <Moon />}
                </motion.span>
              </AnimatePresence>
            </button>
            {status === 'authed' && (
              <Link className="lp-btn lp-btn-primary" to="/dashboard">
                Go to dashboard
              </Link>
            )}
            {status === 'anon' && (
              <>
                <Link className="lp-signin" to="/login">
                  Sign in
                </Link>
                <Link className="lp-btn lp-btn-primary" to="/signup">
                  Start free trial
                </Link>
              </>
            )}
            <button
              type="button"
              className="lp-icon-btn lp-menu-btn"
              aria-expanded={open}
              aria-controls="lp-menu"
              aria-label={open ? 'Close menu' : 'Open menu'}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? <X /> : <Menu />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {open && (
            <motion.nav
              id="lp-menu"
              className="lp-menu"
              aria-label="Sections"
              initial={{ opacity: 0, y: -8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.98, transition: { duration: 0.15 } }}
              transition={{ duration: 0.35, ease: EASE_OUT }}
            >
              {NAV_LINKS.map((l) => (
                <Link key={l.to} to={l.to} onClick={() => setOpen(false)}>
                  {l.label}
                </Link>
              ))}
              {status === 'anon' && (
                <Link className="lp-menu-signin" to="/login">
                  Sign in
                </Link>
              )}
            </motion.nav>
          )}
        </AnimatePresence>
      </div>
    </header>
  );
};
