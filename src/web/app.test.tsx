import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { productName } from '../shared/name';
import type { AppStateResponse } from '../shared/types';
import { App } from './app';

/** Answers the app's requests the way a fresh self-hosted install does, with an empty watchlist. */
function freshInstall(path: string): unknown {
  if (path === '/api/app-state') {
    return {
      mode: 'selfhost',
      signUpOpen: true,
      needsFirstAccount: true,
      passwordResetByMail: false,
      workspace: null,
    } satisfies AppStateResponse;
  }
  if (path === '/api/auth/get-session') return null;
  if (path === '/api/competitors') return { competitors: [] };
  throw new Error(`The test has no answer for ${path}`);
}

beforeEach(() => {
  // The router scrolls to the top when a page loads, and jsdom has no scrollTo.
  window.scrollTo = () => {};
  vi.stubGlobal('fetch', async (input: string) => Response.json(freshInstall(String(input))));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the product name, the state of the install and a blocked add control with the reason', async () => {
  render(<App />);

  const navigation = await screen.findByRole('navigation', { name: 'Main navigation' });
  expect(within(navigation).getByRole('link', { name: 'Watchlist' }).getAttribute('aria-current')).toBe('page');
  expect(screen.getAllByRole('link', { name: productName }).length).toBeGreaterThan(0);

  const action = await screen.findByRole('link', { name: 'Create the admin account' });
  expect(action.getAttribute('href')).toBe('/sign-up');

  // The control stays on the page, cannot be used, and says why.
  const [add] = await screen.findAllByRole('button', { name: /Add competitor/ });
  expect(add).toBeDefined();
  expect((add as HTMLButtonElement).disabled).toBe(true);
  const reason = document.getElementById(add!.getAttribute('aria-describedby') ?? '');
  expect(reason?.textContent).toBe('Create the admin account to add competitors.');
});
