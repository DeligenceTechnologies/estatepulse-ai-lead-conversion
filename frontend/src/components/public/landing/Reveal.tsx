import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT } from './motion';

interface RevealProps {
  children: React.ReactNode;
  /** Seconds to wait after the element enters the screen; use small steps (0.06) for a row. */
  delay?: number;
  className?: string;
  /** Render as a list item when used directly inside <ol>/<ul>. */
  as?: 'div' | 'li';
  /** Slide in from the side instead of from below (px; negative = from the left). */
  x?: number;
  id?: string;
}

/**
 * Fades and lifts its children in the first time they scroll into view, on the
 * page's expo-out curve. It starts as the element enters the screen, so content
 * is never waiting on the reader; with reduced motion it simply appears.
 */
export const Reveal: React.FC<RevealProps> = ({ children, delay = 0, className, as = 'div', x, id }) => {
  const reduce = useReducedMotion();
  const Tag = as === 'li' ? motion.li : motion.div;
  return (
    <Tag
      id={id}
      className={className}
      initial={reduce ? false : x ? { opacity: 0, x } : { opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: true, margin: '0px 0px -48px 0px' }}
      transition={{ duration: 0.6, delay, ease: EASE_OUT }}
    >
      {children}
    </Tag>
  );
};
