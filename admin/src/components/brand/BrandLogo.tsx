import {useApp} from '@/lib/app';

/**
 * The RealtyVA logo, the same files as the website's (frontend/public/brand, copied to public/brand).
 * compact: the mark and "RealtyVA"; mark: the RV house alone, for the collapsed sidebar. The dark
 * theme uses the "-on-dark" files, whose navy is turned near-white so it does not disappear.
 *
 * Size it with a height class; width and height are set so the page does not jump while it loads.
 */
const FILES = {
  compact: {name: 'realtyva-logo-compact', width: 780, height: 148},
  mark: {name: 'realtyva-mark', width: 256, height: 256},
} as const;

export const BrandLogo = ({variant = 'compact', className}: {variant?: keyof typeof FILES; className?: string}) => {
  const {theme} = useApp();
  const file = FILES[variant];
  return (
    <img
      src={`${import.meta.env.BASE_URL}brand/${file.name}${theme === 'dark' ? '-on-dark' : ''}.webp`}
      width={file.width}
      height={file.height}
      alt="RealtyVA"
      className={className}
      draggable={false}
    />
  );
};
