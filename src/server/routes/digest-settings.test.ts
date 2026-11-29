// The digest settings of a workspace, under /api/settings/digest: what a read
// returns, what a save accepts, and what stays out of the answers.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { digestSettingsOf, seedCreativeEvent, seedDigestSettings } from '../../../test/digest';
import { FAKE_API_KEY } from '../../../test/fake-vexqo';
import { signUp } from '../../../test/helpers';
import { startTracker, type TrackerTest } from '../../../test/tracker';
import type { ApiError, DigestSettingsResponse } from '../../shared/types';
import { decryptSecret } from '../db/crypto';
import { digestSettings } from '../db/schema';
import { digestTask } from '../digest/deliver';

const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'tracker@example.test',
};
const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example', VEXQO_API_KEY: FAKE_API_KEY };
const WEBHOOK = 'https://hooks.slack.com/services/T0000000/B0000000/not-a-real-secret';
const PATH = '/api/settings/digest';

let tracker: TrackerTest;

async function start(settings: Record<string, string> = MAIL): Promise<void> {
  tracker = await startTracker({ ...HOSTED, ...settings });
}

beforeEach(() => start());

afterEach(() => {
  tracker.cleanup();
});

async function read(): Promise<DigestSettingsResponse> {
  const response = await tracker.send('GET', PATH);
  expect(response.status).toBe(200);
  return (await response.json()) as DigestSettingsResponse;
}

async function save(body: unknown, as?: Parameters<TrackerTest['send']>[3]): Promise<Response> {
  return tracker.send('PUT', PATH, body, as);
}

describe('reading the digest settings', () => {
  it('gives a workspace that never saved any the defaults: off, 08:00, Monday, both channels off', async () => {
    expect(await read()).toEqual({
      frequency: 'off',
      sendHour: 8,
      weekday: 1,
      timeZone: 'UTC',
      mailConfigured: true,
      email: { enabled: false, address: null, lastDelivery: null },
      slack: { enabled: false, webhook: { stored: false, mask: null }, lastDelivery: null },
    });
  });

  it('says when the server has no mail server to send through', async () => {
    tracker.cleanup();
    await start({});

    expect((await read()).mailConfigured).toBe(false);
  });

  it('answers 401 to a request with no session', async () => {
    expect((await tracker.send('GET', PATH, undefined, null)).status).toBe(401);
    expect((await tracker.send('PUT', PATH, { frequency: 'daily' }, null)).status).toBe(401);
  });
});

describe('saving the digest settings', () => {
  it('stores the frequency, the send time, the weekday and the channels, and reads them back', async () => {
    const response = await save({
      frequency: 'weekly',
      sendHour: 17,
      weekday: 5,
      emailEnabled: true,
      emailAddress: 'owner@example.test',
      slackEnabled: true,
      slackWebhook: WEBHOOK,
    });

    expect(response.status).toBe(200);
    const saved = (await response.json()) as DigestSettingsResponse;
    expect(saved).toMatchObject({
      frequency: 'weekly',
      sendHour: 17,
      weekday: 5,
      email: { enabled: true, address: 'owner@example.test' },
      slack: { enabled: true, webhook: { stored: true } },
    });
    expect(await read()).toEqual(saved);
  });

  it('changes only the fields it is given', async () => {
    await save({ frequency: 'daily', emailEnabled: true, emailAddress: 'owner@example.test' });

    await save({ sendHour: 6 });

    expect(await read()).toMatchObject({
      frequency: 'daily',
      sendHour: 6,
      email: { enabled: true, address: 'owner@example.test' },
    });
  });

  it.each([
    ['http://hooks.slack.com/services/T0/B0/x'],
    ['https://hooks.slack.com.evil.example/services/T0/B0/x'],
    ['https://evil.example/https://hooks.slack.com/services/T0/B0/x'],
    ['https://hooks.slack.com/other/T0/B0/x'],
    ['https://hooks.slack.com/services/'],
    ['hooks.slack.com/services/T0/B0/x'],
  ])('refuses a Slack address that is not an incoming webhook of Slack: %s', async (address) => {
    const response = await save({ slackEnabled: true, slackWebhook: address });

    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
    expect(await read()).toMatchObject({ slack: { enabled: false, webhook: { stored: false } } });
  });

  it('stores the Slack address encrypted and never returns it, only its mask', async () => {
    const saved = await save({ slackEnabled: true, slackWebhook: WEBHOOK });
    const body = await saved.text();

    const stored = digestSettingsOf(tracker.deps.db, tracker.user.workspaceId).slackWebhookEncrypted;
    expect(stored).not.toBeNull();
    expect(stored).not.toContain('hooks.slack.com');
    expect(decryptSecret(stored as string, tracker.deps.env.APP_SECRET)).toBe(WEBHOOK);
    for (const text of [body, JSON.stringify(await read())]) {
      expect(text).not.toContain('hooks.slack.com');
      expect(text).not.toContain('not-a-real-secret');
      expect(text).not.toContain('T0000000');
    }
    expect((await read()).slack.webhook).toEqual({ stored: true, mask: expect.stringMatching(/^••••/) });
  });

  it('keeps the Slack address when a save does not mention it', async () => {
    await save({ slackEnabled: true, slackWebhook: WEBHOOK });

    await save({ frequency: 'daily' });

    expect(digestSettingsOf(tracker.deps.db, tracker.user.workspaceId).slackWebhookEncrypted).not.toBeNull();
    expect((await read()).slack).toMatchObject({ enabled: true, webhook: { stored: true } });
  });

  it('removes the Slack address and switches Slack off when it is saved empty', async () => {
    await save({ slackEnabled: true, slackWebhook: WEBHOOK });

    const response = await save({ slackWebhook: '' });

    expect(response.status).toBe(200);
    expect((await read()).slack).toMatchObject({ enabled: false, webhook: { stored: false, mask: null } });
    expect(digestSettingsOf(tracker.deps.db, tracker.user.workspaceId).slackWebhookEncrypted).toBeNull();
  });

  it('refuses to switch a channel on that has no address', async () => {
    const slack = await save({ slackEnabled: true });
    const email = await save({ emailEnabled: true });

    expect(slack.status).toBe(400);
    expect(email.status).toBe(400);
  });

  it('refuses to switch email on in a save that gives an empty address, and keeps what was saved', async () => {
    await save({ frequency: 'daily', emailEnabled: true, emailAddress: 'owner@example.test' });

    const empty = await save({ emailEnabled: true, emailAddress: '' });
    const none = await save({ emailEnabled: true, emailAddress: null });

    for (const response of [empty, none]) {
      expect(response.status).toBe(400);
      expect((await response.json()) as ApiError).toEqual({
        code: 'INVALID_REQUEST',
        message: 'emailAddress is needed to switch email digests on.',
      });
    }
    expect((await read()).email).toMatchObject({ enabled: true, address: 'owner@example.test' });
    // An empty address by itself still removes the address and switches the channel off.
    expect((await save({ emailAddress: '' })).status).toBe(200);
    expect((await read()).email).toMatchObject({ enabled: false, address: null });
  });

  it.each([
    [{ frequency: 'monthly' }],
    [{ sendHour: 24 }],
    [{ sendHour: -1 }],
    [{ sendHour: 8.5 }],
    [{ weekday: 0 }],
    [{ weekday: 8 }],
    [{ emailAddress: 'not an address' }],
    [{ emailEnabled: 'yes' }],
  ])('refuses %j', async (body) => {
    const response = await save(body);

    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
  });

  it('starts the count of a channel at the next tick when the channel is switched on, so a month of events does not go out at once', async () => {
    const { workspaceId } = tracker.user;
    seedDigestSettings(tracker.deps.db, workspaceId, {
      frequency: 'off',
      emailAddress: 'owner@example.test',
      emailWatermarkAt: Date.UTC(2026, 9, 1),
    });

    await save({ frequency: 'daily', emailEnabled: true });

    expect(digestSettingsOf(tracker.deps.db, workspaceId).emailWatermarkAt).toBeNull();
  });

  it('keeps the count of a channel that was on already', async () => {
    const { workspaceId } = tracker.user;
    seedDigestSettings(tracker.deps.db, workspaceId, {
      frequency: 'daily',
      emailEnabled: true,
      emailAddress: 'owner@example.test',
      emailWatermarkAt: Date.UTC(2026, 10, 1),
    });

    await save({ sendHour: 9 });

    expect(digestSettingsOf(tracker.deps.db, workspaceId).emailWatermarkAt).toBe(Date.UTC(2026, 10, 1));
  });
});

describe('the digest settings of another workspace', () => {
  it('cannot be read or changed', async () => {
    await save({ frequency: 'daily', sendHour: 6, slackEnabled: true, slackWebhook: WEBHOOK });
    const other = await signUp(tracker.deps);

    const theirs = (await (await tracker.send('GET', PATH, undefined, other)).json()) as DigestSettingsResponse;
    expect(theirs).toMatchObject({ frequency: 'off', sendHour: 8, slack: { enabled: false, webhook: { stored: false } } });

    const changed = await save({ frequency: 'weekly', sendHour: 22, emailEnabled: true, emailAddress: 'other@example.test' }, other);
    expect(changed.status).toBe(200);

    // The first workspace is as it was, and the other one has what it saved.
    expect(await read()).toMatchObject({
      frequency: 'daily',
      sendHour: 6,
      email: { enabled: false, address: null },
      slack: { enabled: true, webhook: { stored: true } },
    });
    expect(tracker.deps.db.select().from(digestSettings).where(eq(digestSettings.workspaceId, other.workspaceId)).get()).toMatchObject({
      frequency: 'weekly',
      emailAddress: 'other@example.test',
      slackWebhookEncrypted: null,
    });
  });
});

describe('the last delivery of a channel', () => {
  it('shows a webhook that answered 404 as failed with a kind of failure, and nothing of its answer', async () => {
    const { workspaceId } = tracker.user;
    const competitorId = tracker.follow();
    await save({ frequency: 'daily', sendHour: 8, slackEnabled: true, slackWebhook: WEBHOOK });
    // The count of a new channel starts at the first tick.
    const task = digestTask(tracker.deps, {
      fetch: async () => new Response('no_service: the hook is gone', { status: 404 }),
    });
    await task.run(Date.UTC(2026, 10, 10, 6));
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: Date.UTC(2026, 10, 10, 7),
      title: 'Summer sale',
    });

    await task.run(Date.UTC(2026, 10, 10, 8));

    const settings = await read();
    expect(settings.slack.lastDelivery).toMatchObject({ state: 'failed', failureKind: 'refused', sentAt: null });
    expect(settings.email.lastDelivery).toBeNull();
    expect(JSON.stringify(settings)).not.toContain('no_service');
    expect(JSON.stringify(settings)).not.toContain('hooks.slack.com');
  });

  it('shows a digest that went out as sent, with the time', async () => {
    const { workspaceId } = tracker.user;
    const competitorId = tracker.follow();
    await save({ frequency: 'daily', sendHour: 8, slackEnabled: true, slackWebhook: WEBHOOK });
    const task = digestTask(tracker.deps, { fetch: async () => new Response('ok') });
    await task.run(Date.UTC(2026, 10, 10, 6));
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: Date.UTC(2026, 10, 10, 7),
      title: 'Summer sale',
    });

    await task.run(Date.UTC(2026, 10, 10, 8, 2));

    expect((await read()).slack.lastDelivery).toEqual({
      state: 'sent',
      failureKind: null,
      attemptedAt: Date.UTC(2026, 10, 10, 8, 2),
      sentAt: Date.UTC(2026, 10, 10, 8, 2),
    });
  });
});
