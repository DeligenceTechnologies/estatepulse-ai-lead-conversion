import React, { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { AskExamples } from './landing/AskExamples';
import { AssistantEverywhere } from './landing/AssistantEverywhere';
import { AssistantStep } from './landing/AssistantStep';
import { BuiltIn } from './landing/BuiltIn';
import { CaptureStep, FollowUpStep } from './landing/Chapters';
import { ContactSection } from './landing/ContactSection';
import { Faq } from './landing/Faq';
import { FinalCta } from './landing/FinalCta';
import { Hero } from './landing/Hero';
import { HowItWorks } from './landing/HowItWorks';
import { IntegrationsGrid } from './landing/IntegrationsGrid';
import { LandingShell } from './landing/LandingShell';
import { WorksWith } from './landing/WorksWith';
import { MemoryLayers } from './landing/MemoryLayers';
import { Problem } from './landing/Problem';
import { Reveal } from './landing/Reveal';
import { Safety } from './landing/Safety';
import { TryCallSection } from './landing/TryCallSection';

/**
 * The public home page, shown at `/` to anyone who is not signed in.
 *
 * It is told as one story for someone who has never heard of RealtyVA:
 *   1. Hero: what it is and what it does, with one example lead from form to
 *      booked meeting, ending with a question to the assistant.
 *   2. The problem: sourced numbers on slow replies, and the three reasons it
 *      keeps happening (Problem.tsx, PAINS).
 *   3. How it works: three steps, one per reason, each linking down.
 *   3a. Try the AI agent (#try-call): the visitor plays a home buyer and the AI
 *      agent calls their phone, the way it calls a new lead (TryCallSection).
 *   4. Step 1, catch every lead (#capture).
 *   5. Step 2, follow up in minutes (#follow-up): call, text, book, score.
 *   6. Step 3, run it all by asking (#assistant): the assistant, things to ask,
 *      where to reach it, and its memory.
 *   7. Safety and control, integrations, the smaller features, FAQ, and how to
 *      get started.
 *   8. Book a demo and Contact us (#contact, also its own page at /contact):
 *      the demo calendar in a dialog, and a message form saved for the team.
 *
 * Claims only what the product does today, checked in the code on 2026-12-09:
 * every assistant write is a card the user approves; memory about the user is
 * saved only when they ask or accept an offer; first contact with a lead is a
 * text, then the AI call about a minute later, inside the lead's calling hours;
 * later steps follow the strategy the office sets, and a booking or an opt-out
 * ends them; Calendly round-robin booking (the host becomes the agent) and live
 * transfer; there is NO automatic assignment by area. Every product picture is
 * coded, with made-up people and businesses. No invented metrics, testimonials, customer
 * logos or pricing; the only numbers are third-party, each linked to its source.
 *
 * Styling lives in landing/landing.css, scoped to `.lp`, with a dark and a light
 * look that follow the app's theme setting.
 */
export const LandingPage: React.FC = () => {
  const { hash, key } = useLocation();
  const landed = useRef(false);

  // The router does not scroll to a hash itself (e.g. /#faq from /terms). `key`
  // changes on every navigation, so the same link works twice in a row. Arriving
  // on the page jumps straight there; a link clicked on the page glides, unless
  // the reader prefers reduced motion.
  useEffect(() => {
    const glide = landed.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    landed.current = true;
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: glide ? 'smooth' : 'auto' });
  }, [hash, key]);

  return (
    <LandingShell>
      <main>
        <Hero />
        <WorksWith />
        <Problem />
        <HowItWorks />
        <TryCallSection />
        <CaptureStep />
        <FollowUpStep />
        <AssistantStep />
        <AskExamples />
        <AssistantEverywhere />
        <MemoryLayers />
        <Safety />
        <IntegrationsGrid />
        <BuiltIn />

        <section className="lp-section" id="faq" aria-labelledby="lp-faq-title">
          <div className="lp-wrap">
            <Reveal className="lp-sec-head center">
              <span className="lp-eyebrow">FAQ</span>
              <h2 id="lp-faq-title" className="lp-h2">
                Questions, <em>answered.</em>
              </h2>
              <p className="lp-lede">How RealtyVA and its assistant work, before you sign up.</p>
            </Reveal>
            <Reveal delay={0.05}>
              <Faq />
            </Reveal>
          </div>
        </section>

        <FinalCta />
        <ContactSection />
      </main>
    </LandingShell>
  );
};
