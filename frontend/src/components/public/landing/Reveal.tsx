import React from 'react';
import { motion, useReducedMotion } from 'motion/react';

interface RevealProps {
  children: React.ReactNode;
  delay?: number;
  className?: string;
  /** Render as a list item when used directly inside <ol>/<ul>. */
  as?: 'div' | 'li';
  /** Slide in from the side instead of from below (px; negative = from the left). */
  x?: number;
}

/**
 * Fades and lifts its children in the first time they scroll into view. Kept
 * quick on purpose: it starts as soon as the element enters the screen, runs
 * 0.3s, and staggers are compressed so a row of cards lands almost together.
 */
export const Reveal: React.FC<RevealProps> = ({ children, delay = 0, className, as = 'div', x }) => {
  const reduce = useReducedMotion();
  const Tag = as === 'li' ? motion.li : motion.div;
  return (
    <Tag
      className={className}
      initial={reduce ? false : x ? { opacity: 0, x } : { opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -40px 0px' }}
      transition={{ duration: 0.3, delay: delay * 0.6, ease: [0.2, 0.8, 0.2, 1] }}
    >
      {children}
    </Tag>
  );
};
