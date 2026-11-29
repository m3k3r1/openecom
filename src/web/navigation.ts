// The groups of the sidebar. A new page gets a route in router.tsx and an
// item here.

import type { LinkProps } from '@tanstack/react-router';
import { Compass, Gauge, LayoutGrid, type LucideIcon, Settings } from 'lucide-react';

export interface NavItem {
  to: LinkProps['to'];
  label: string;
  icon: LucideIcon;
  /**
   * The start of the paths the item is marked active on. Without it the item
   * is active on its own path and the ones below it.
   */
  activeOn?: string[];
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const navGroups: NavGroup[] = [
  {
    label: 'Overview',
    // A competitor's page belongs to the watchlist.
    items: [{ to: '/', label: 'Watchlist', icon: LayoutGrid, activeOn: ['/competitors'] }],
  },
  {
    label: 'Research',
    items: [{ to: '/discover', label: 'Discover', icon: Compass }],
  },
  {
    label: 'Account',
    items: [
      { to: '/usage', label: 'Usage', icon: Gauge },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

/** Whether an item is the one for the page at `pathname`. */
export function isActiveItem(item: NavItem, pathname: string): boolean {
  const own = String(item.to);
  if (pathname === own) return true;
  const starts = [...(item.activeOn ?? []), ...(own === '/' ? [] : [own])];
  return starts.some((start) => pathname === start || pathname.startsWith(`${start}/`));
}
