// The groups of the sidebar. A new page gets a route in router.tsx and an
// item here.

import type { LinkProps } from '@tanstack/react-router';
import { Compass, CreditCard, Gauge, LayoutGrid, type LucideIcon, Settings } from 'lucide-react';
import type { AppStateResponse } from '../shared/types';

export interface NavItem {
  to: LinkProps['to'];
  label: string;
  icon: LucideIcon;
  /**
   * The start of the paths the item is marked active on. Without it the item
   * is active on its own path and the ones below it.
   */
  activeOn?: string[];
  /** True for a page that only a workspace on a server that sells subscriptions has. */
  needsBilling?: boolean;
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
      { to: '/billing', label: 'Billing', icon: CreditCard, needsBilling: true },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

/**
 * The groups of the sidebar for the app state. The billing page is listed
 * only once the app state says the workspace has billing, so it never shows
 * on a server without it, nor before the state is read.
 */
export function navGroupsFor(appState: AppStateResponse | undefined): NavGroup[] {
  const billed = Boolean(appState?.workspace?.billing);
  return navGroups.map((group) => ({
    ...group,
    items: group.items.filter((item) => billed || !item.needsBilling),
  }));
}

/** Whether an item is the one for the page at `pathname`. */
export function isActiveItem(item: NavItem, pathname: string): boolean {
  const own = String(item.to);
  if (pathname === own) return true;
  const starts = [...(item.activeOn ?? []), ...(own === '/' ? [] : [own])];
  return starts.some((start) => pathname === start || pathname.startsWith(`${start}/`));
}
