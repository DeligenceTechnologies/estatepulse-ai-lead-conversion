import React, { useState } from 'react';
import { ImageIcon } from 'lucide-react';
import { useTheme } from '../../../lib/theme';

/**
 * Every screenshot slot on the home page. Each one has a dark and a light file
 * in public/screens, so the picture matches the page's look:
 *   /screens/<name>-dark.webp   shown on the Midnight look
 *   /screens/<name>-light.webp  shown on the Beige look
 * Captured from the demo org (backend `seed:demo`) at 1440×810, 2× scale. If a
 * file is missing, a labelled blank frame shows which file goes there.
 */
export type ShotName = 'lead-scoring' | 'duplicates';

export const LandingShot: React.FC<{ name: ShotName; alt: string; className?: string }> = ({
  name,
  alt,
  className = '',
}) => {
  // Read the theme directly: useLandingLook also paints <body>, which only the shell should do.
  const [theme] = useTheme();
  const file = `${name}-${theme}.webp`;
  const src = `/screens/${file}`;
  // Remember which file failed, so switching look tries the other file again.
  const [missing, setMissing] = useState<string | null>(null);

  if (missing === src) {
    return (
      <div className={`lp-shot lp-shot-empty ${className}`} role="img" aria-label={alt}>
        <ImageIcon aria-hidden />
        <span>Screenshot: {file}</span>
      </div>
    );
  }
  return (
    <img
      className={`lp-shot ${className}`}
      src={src}
      alt={alt}
      width={1280}
      height={720}
      loading="lazy"
      decoding="async"
      onError={() => setMissing(src)}
    />
  );
};
