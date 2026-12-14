import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LandingShell } from '../landing/LandingShell';
import { GUIDE_SECTIONS } from './guideContent';
import './guide.css';

const WIDE = '(min-width: 1024px)';
/** How far below the top of the window a section's heading counts as "being read": under the sticky nav. */
const READ_LINE = 130;

const num = (i: number) => String(i + 1).padStart(2, '0');

/**
 * /guide, open to everyone: how to set up and use RealtyVA, step by step, with a screenshot for each
 * part. A list of contents sits beside the guide on wide screens and folds away above it on narrow ones.
 */
export const GuidePage: React.FC = () => {
  const { hash } = useLocation();
  const [active, setActive] = useState(GUIDE_SECTIONS[0].id);
  const [tocOpen, setTocOpen] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  const tocRef = useRef<HTMLDetailsElement>(null);

  // The router keeps the previous page's scroll position; open at the top, or at the section linked to.
  useEffect(() => {
    const target = hash ? document.getElementById(hash.slice(1)) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [hash]);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Product guide · RealtyVA';
    return () => {
      document.title = previous;
    };
  }, []);

  // The contents stay open on wide screens, where they cannot be folded.
  useEffect(() => {
    const query = window.matchMedia(WIDE);
    const onChange = () => setTocOpen(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Marks the section being read in the contents.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      let current = GUIDE_SECTIONS[0].id;
      for (const section of GUIDE_SECTIONS) {
        const el = document.getElementById(section.id);
        if (el && el.getBoundingClientRect().top <= READ_LINE) current = section.id;
      }
      // At the very bottom, the last section is the one being read even if its heading never reaches the line.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        current = GUIDE_SECTIONS[GUIDE_SECTIONS.length - 1].id;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // Keeps the marked entry in sight when the contents list scrolls on its own.
  useEffect(() => {
    const toc = tocRef.current;
    const link = toc?.querySelector<HTMLAnchorElement>(`a[href="#${active}"]`);
    if (!toc || !link || toc.scrollHeight <= toc.clientHeight) return;
    const top = link.offsetTop - toc.offsetTop;
    if (top < toc.scrollTop + 40) toc.scrollTop = Math.max(0, top - 40);
    else if (top + link.offsetHeight > toc.scrollTop + toc.clientHeight - 40) {
      toc.scrollTop = top + link.offsetHeight - toc.clientHeight + 40;
    }
  }, [active]);

  const onTocClick = () => {
    if (!window.matchMedia(WIDE).matches) setTocOpen(false);
  };

  return (
    <LandingShell>
      <main className="lp-wrap lp-guide">
        <div className="lp-guide-head">
          <span className="lp-eyebrow">Product guide</span>
          <h1 className="lp-h2">How to use RealtyVA</h1>
          <p className="lp-guide-date">Last updated December 10, 2026</p>
          <p className="lp-lede">
            Everything you need to set up your office, bring in your leads and let the AI agent follow up with them,
            one step at a time.
          </p>
        </div>

        <div className="lp-guide-grid">
          <details
            ref={tocRef}
            className="lp-guide-toc"
            open={tocOpen}
            onToggle={(e) => setTocOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary>Contents</summary>
            <nav aria-label="Guide contents">
              <ol>
                {GUIDE_SECTIONS.map((section, i) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      aria-current={active === section.id ? 'true' : undefined}
                      onClick={onTocClick}
                    >
                      <span>{num(i)}</span>
                      {section.title}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
          </details>

          <div className="lp-guide-body">
            {GUIDE_SECTIONS.map((section, i) => (
              <section id={section.id} key={section.id} className="lp-guide-sec">
                <h2>
                  <span className="num">{num(i)}</span>
                  {section.title}
                </h2>
                {section.body}
              </section>
            ))}

            <div className="lp-guide-help">
              <h2>Still stuck?</h2>
              <p>Tell us what you are trying to do and we will help you set it up.</p>
              <Link className="lp-btn lp-btn-primary" to="/contact">
                Contact us
              </Link>
            </div>
          </div>
        </div>
      </main>
    </LandingShell>
  );
};
