import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../lib/theme';
import { IconButton } from '../common/Button';

/**
 * The navbar's light/dark switch, the same one-click flip as the home page. It changes the one saved
 * setting, so Settings → Appearance (and the profile menu's Appearance drawer) show the new mode, and
 * the brand colour and button choices made there stay as they are.
 */
export const ThemeToggle: React.FC = () => {
  const [theme, toggle] = useTheme();
  const reduce = useReducedMotion();
  const toLight = theme === 'dark';
  return (
    <IconButton
      onClick={toggle}
      aria-label={toLight ? 'Switch to the light theme' : 'Switch to the dark theme'}
      title={toLight ? 'Light theme' : 'Dark theme'}
      icon={
        // Keyed by theme, so each flip mounts a fresh icon that turns into place.
        <motion.span
          key={theme}
          className="grid place-items-center"
          initial={reduce ? false : { rotate: -90, opacity: 0, scale: 0.6 }}
          animate={{ rotate: 0, opacity: 1, scale: 1 }}
          transition={{ duration: 0.2 }}
        >
          {toLight ? <Sun className="w-full h-full" /> : <Moon className="w-full h-full" />}
        </motion.span>
      }
    />
  );
};
