import React from 'react';
import { useTheme } from '../../lib/theme';

/**
 * The RealtyVA logo. The files are cut from the brand image by
 * docs/brand/build_logo.py into public/brand.
 *
 * - full: mark, divider, "RealtyVA" and the tagline. For places with room:
 *   the sign-in pages and the home page footer.
 * - compact: mark and "RealtyVA" only, for headers, where the tagline would be
 *   too small to read.
 * - mark: the RV house mark alone, for the collapsed sidebar.
 *
 * The original navy-and-teal logo is made for light backgrounds. On the dark
 * theme its navy would disappear, so the "-on-dark" files turn the navy
 * near-white and keep the teal.
 *
 * Size it with a height class plus w-auto; width and height are set so the
 * page does not jump while it loads.
 */
export type BrandLogoVariant = 'full' | 'compact' | 'mark';

const FILES: Record<BrandLogoVariant, { name: string; width: number; height: number }> = {
  full: { name: 'realtyva-logo', width: 964, height: 198 },
  compact: { name: 'realtyva-logo-compact', width: 780, height: 148 },
  mark: { name: 'realtyva-mark', width: 256, height: 256 },
};

export const BrandLogo: React.FC<{ variant?: BrandLogoVariant; className?: string; alt?: string }> = ({
  variant = 'compact',
  className,
  alt = 'RealtyVA',
}) => {
  const [theme] = useTheme();
  const file = FILES[variant];
  return (
    <img
      src={`/brand/${file.name}${theme === 'dark' ? '-on-dark' : ''}.webp`}
      width={file.width}
      height={file.height}
      alt={alt}
      className={className}
      draggable={false}
    />
  );
};
