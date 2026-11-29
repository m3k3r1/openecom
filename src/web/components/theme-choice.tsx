import { Monitor, Moon, Sun } from 'lucide-react';
import type { ReactNode } from 'react';
import { setThemePreference, type ThemePreference, useThemePreference } from '../lib/theme';
import { Segmented } from './ui/segmented';

const CHOICES: { value: ThemePreference; label: string; icon: ReactNode }[] = [
  { value: 'system', label: 'System', icon: <Monitor aria-hidden /> },
  { value: 'light', label: 'Light', icon: <Sun aria-hidden /> },
  { value: 'dark', label: 'Dark', icon: <Moon aria-hidden /> },
];

/** The choice between the light theme, the dark theme and the system's own setting. */
export function ThemeChoice() {
  const preference = useThemePreference();
  return <Segmented label="Theme" items={CHOICES} value={preference} onChange={setThemePreference} />;
}
