import React, { useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useInView, useReducedMotion } from 'motion/react';
import { IntegrationLogo } from './IntegrationLogo';
import { Reveal } from './Reveal';
import { COMING_SOON, INTEGRATIONS, KIND_LABELS, type IntegrationKind } from './integrations';

type Filter = IntegrationKind | 'all';
const FILTERS: Filter[] = ['all', 'source', 'crm', 'calendar', 'messaging'];

/**
 * A board of sockets. Pick a kind and the board rearranges; point at a tile and
 * it "plugs in": the cable runs into the socket, the light turns on and the
 * tile says what it does once connected.
 */
export const IntegrationsGrid: React.FC = () => {
  const [filter, setFilter] = useState<Filter>('all');
  const reduce = useReducedMotion();
  const boardRef = useRef<HTMLUListElement>(null);
  const live = useInView(boardRef, { once: true, margin: '0px 0px -80px 0px' });
  const shown = INTEGRATIONS.filter((i) => filter === 'all' || i.kinds.includes(filter));

  return (
    <section className="lp-section lp-plugs" id="integrations" aria-labelledby="lp-plugs-title">
      <div className="lp-wrap">
        <div className="lp-plugs-head">
          <Reveal className="lp-sec-head">
            <span className="lp-eyebrow">Integrations</span>
            <h2 id="lp-plugs-title" className="lp-h2">
              Plug in what you <em>already use.</em>
            </h2>
            <p className="lp-lede">
              Forms, CRMs, calendars and chat, each connected from one page in the app. Make HubSpot or Airtable your
              main CRM and every approved lead is copied there, with edits flowing back.
            </p>
          </Reveal>
          <Reveal delay={0.05}>
            <LayoutGroup id="lp-plug-filter">
              <div className="lp-plug-filters" role="tablist" aria-label="Filter integrations">
                {FILTERS.map((f) => {
                  const count = f === 'all' ? INTEGRATIONS.length : INTEGRATIONS.filter((i) => i.kinds.includes(f)).length;
                  const on = f === filter;
                  return (
                    <button
                      key={f}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      className={on ? 'is-on' : ''}
                      onClick={() => setFilter(f)}
                    >
                      {on && (
                        <motion.span
                          layoutId="lp-plug-pill"
                          className="lp-plug-pill"
                          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                        />
                      )}
                      <span className="t">{KIND_LABELS[f]}</span>
                      <span className="n">{count}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>
          </Reveal>
        </div>

        <motion.ul ref={boardRef} className={`lp-plug-board ${live ? 'is-live' : ''}`} layout={!reduce}>
          <AnimatePresence mode="popLayout" initial={false}>
            {shown.map((item, i) => (
              <motion.li
                key={item.name}
                layout={!reduce}
                initial={reduce ? false : { opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={reduce ? undefined : { opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
                transition={{ type: 'spring', stiffness: 480, damping: 34 }}
              >
                <div className="lp-plug" tabIndex={0} style={{ ['--i' as string]: i }}>
                  <span className="lp-plug-socket">
                    <IntegrationLogo item={item} />
                  </span>
                  <span className="lp-plug-name">{item.name}</span>
                  <span className="lp-plug-does">{item.does}</span>
                  <span className="lp-plug-cable" aria-hidden>
                    <i />
                  </span>
                  <span className="lp-plug-led" aria-hidden />
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </motion.ul>

        <Reveal className="lp-soon">
          <span className="lp-soon-label">Coming soon</span>
          <ul>
            {COMING_SOON.map((item) => (
              <li key={item.name}>
                <IntegrationLogo item={item} />
                {item.name}
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
};
