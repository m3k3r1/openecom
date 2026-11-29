import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppStateResponse,
  DigestChannelDelivery,
  DigestFailureKind,
  DigestSettingsResponse,
  SettingsResponse,
} from '../../shared/types';
import { DigestSettingsSection, deliverySentence } from './digest-settings';

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 12);

function sent(hoursAgo: number): DigestChannelDelivery {
  const at = NOW - hoursAgo * HOUR_MS;
  return { state: 'sent', failureKind: null, attemptedAt: at, sentAt: at };
}

function failed(failureKind: DigestFailureKind | null): DigestChannelDelivery {
  return { state: 'failed', failureKind, attemptedAt: NOW - HOUR_MS, sentAt: null };
}

describe('the last delivery of a channel, in words', () => {
  it('says that nothing went out yet for a channel with no delivery', () => {
    expect(deliverySentence('email', null, NOW)).toBe('No digest sent yet');
    expect(deliverySentence('slack', null, NOW)).toBe('No digest sent yet');
  });

  it('says how long ago the last digest was sent', () => {
    expect(deliverySentence('slack', sent(2), NOW)).toBe('Sent 2 hours ago');
    expect(deliverySentence('email', sent(72), NOW)).toBe('Sent 3 days ago');
  });

  it('names why a Slack delivery failed', () => {
    expect(deliverySentence('slack', failed('refused'), NOW)).toBe('Delivery failed: the address refused the message');
    expect(deliverySentence('slack', failed('rate_limited'), NOW)).toBe('Delivery failed: Slack asked to slow down');
    expect(deliverySentence('slack', failed('unreachable'), NOW)).toBe(
      'Delivery failed: the address could not be reached',
    );
    expect(deliverySentence('slack', failed('timeout'), NOW)).toBe('Delivery failed: no answer came in time');
  });

  it('names the mail server for a failed email, which has no address of Slack', () => {
    expect(deliverySentence('email', failed('refused'), NOW)).toBe(
      'Delivery failed: the mail server refused the message',
    );
    expect(deliverySentence('email', failed('unreachable'), NOW)).toBe(
      'Delivery failed: the mail server could not be reached',
    );
    expect(deliverySentence('email', failed('timeout'), NOW)).toBe('Delivery failed: no answer came in time');
  });

  it('asks for the Slack address again when the stored one can no longer be read', () => {
    expect(deliverySentence('slack', failed('address_unreadable'), NOW)).toBe('Enter the Slack address again');
  });

  it('says only that the delivery failed when the server gave no kind', () => {
    expect(deliverySentence('email', failed(null), NOW)).toBe('Delivery failed');
  });
});

describe('the digest section of the settings page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const appState: AppStateResponse = {
    mode: 'selfhost',
    signUpOpen: false,
    needsFirstAccount: false,
    passwordResetByMail: true,
    workspace: null,
  };
  const settings: SettingsResponse = {
    workspace: { name: 'Workspace', timeZone: 'Europe/Lisbon' },
    key: { stored: false, mask: null },
    creditState: 'ok',
    creditsNeeded: null,
    mailConfigured: true,
  };

  function show(digest: DigestSettingsResponse) {
    vi.stubGlobal('fetch', async () => Response.json(digest));
    // A switch measures itself, and jsdom has nothing to measure with.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <DigestSettingsSection settings={settings} appState={appState} />
      </QueryClientProvider>,
    );
  }

  it('shows the last delivery of each channel in words, and a stored Slack address as its mask', async () => {
    const now = Date.now();
    show({
      frequency: 'daily',
      sendHour: 8,
      weekday: 1,
      timeZone: 'Europe/Lisbon',
      mailConfigured: true,
      email: {
        enabled: true,
        address: 'reader@example.test',
        lastDelivery: { state: 'sent', failureKind: null, attemptedAt: now - 2 * HOUR_MS, sentAt: now - 2 * HOUR_MS },
      },
      slack: {
        enabled: true,
        webhook: { stored: true, mask: '••••' },
        lastDelivery: { state: 'failed', failureKind: 'address_unreadable', attemptedAt: now - HOUR_MS, sentAt: null },
      },
    });

    const section = within(await screen.findByRole('form', { name: 'Digests' }));
    expect(section.getByText('Sent 2 hours ago')).toBeTruthy();
    expect(section.getByText('Enter the Slack address again')).toBeTruthy();
    // The stored address shows as its mask with the way to replace it, and there is no field holding it.
    expect(section.getByText('••••')).toBeTruthy();
    expect(section.getByRole('button', { name: 'Replace' })).toBeTruthy();
    expect(section.queryByLabelText('Slack webhook address')).toBeNull();
    expect(section.getByText('Europe/Lisbon')).toBeTruthy();
  });
});
