import React from 'react';
import { CircleCheck } from 'lucide-react';
import { Reveal } from './Reveal';

/**
 * The heading of one of the three steps in "How it works": which step it is,
 * what it is called, and which of the problems above it fixes. Keeping the
 * same shape on all three lets a first-time reader see where they are.
 */
export const StepHead: React.FC<{
  n: 1 | 2 | 3;
  name: string;
  titleId: string;
  title: React.ReactNode;
  lede: React.ReactNode;
  fixes: string;
  center?: boolean;
  bare?: boolean;
}> = ({ n, name, titleId, title, lede, fixes, center, bare }) => {
  const body = (
    <>
      <span className="lp-step-tag">
        <b>Step {n} of 3</b>
        {name}
      </span>
      <h2 id={titleId} className="lp-h2">
        {title}
      </h2>
      <p className="lp-lede">{lede}</p>
      <span className="lp-fixes">
        <CircleCheck />
        Fixes: {fixes.toLowerCase()}
      </span>
    </>
  );
  // `bare` leaves the reveal and layout to the caller (Step 1 puts it beside a picture).
  if (bare) return body;
  return <Reveal className={`lp-sec-head lp-step-head ${center ? 'center' : ''}`}>{body}</Reveal>;
};
