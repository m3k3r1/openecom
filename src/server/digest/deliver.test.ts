// When a digest goes out, and what happens to it on the way: the send time in
// the workspace's time zone, one digest for each send time and channel, the
// watermark that moves only after a send, and the failures. Mail is read from
// the test mailbox and Slack posts from a fake webhook.

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { digestSettingsOf, seedCreativeEvent, seedDigestSettings, setTimeZone } from '../../../test/digest';
import { FAKE_API_KEY, rawCreative, rawProduct } from '../../../test/fake-vexqo';
import { signUp } from '../../../test/helpers';
import { HOUR_MS, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import { encryptSecret } from '../db/crypto';
import { competitor, digestDelivery } from '../db/schema';
import type { MailMessage, SendMail } from '../mail';
import { digestTask } from './deliver';

const APP_URL = 'https://app.example';
const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'tracker@example.test',
};
const HOSTED = { APP_MODE: 'hosted', APP_URL, VEXQO_API_KEY: FAKE_API_KEY };
const WEBHOOK = 'https://hooks.slack.com/services/T0000000/B0000000/not-a-real-secret';

/** A moment in UTC. The month is 1 to 12. */
function at(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute);
}

interface Post {
  url: string;
  text: string;
  init: RequestInit;
}

/** What Slack's incoming webhook would be, as far as the digests can tell. */
function createFakeWebhook() {
  const posts: Post[] = [];
  const answer: { status: number; body: string; error: Error | null; headers: Record<string, string> } = {
    status: 200,
    body: 'ok',
    error: null,
    headers: {},
  };
  const fetchFake: typeof fetch = async (input, init) => {
    posts.push({ url: String(input), text: (JSON.parse(String(init?.body)) as { text: string }).text, init: init ?? {} });
    if (answer.error) throw answer.error;
    return new Response(answer.status === 302 ? null : answer.body, { status: answer.status, headers: answer.headers });
  };
  return { fetch: fetchFake, posts, answer };
}

let tracker: TrackerTest;
let webhook: ReturnType<typeof createFakeWebhook>;
let workspaceId: string;
let competitorId: string;
/** What the task sends mail through in place of the test mailbox. A test sets it to make a send fail. */
let mailer: SendMail | undefined;
let task: ReturnType<typeof digestTask>;

// The watermark every test starts from.
const START = at(2026, 11, 9);

async function start(settings: Record<string, string> = MAIL): Promise<void> {
  tracker = await startTracker({ ...HOSTED, ...settings });
  webhook = createFakeWebhook();
  workspaceId = tracker.user.workspaceId;
  competitorId = tracker.follow();
  const real = tracker.deps.sendMail;
  mailer = undefined;
  task = digestTask({ ...tracker.deps, sendMail: real && ((message) => (mailer ?? real)(message)) }, { fetch: webhook.fetch });
}

/** Turns on daily digests at 08:00 by email and Slack, from `START`. */
function configure(values: Partial<Parameters<typeof seedDigestSettings>[2]> = {}): void {
  seedDigestSettings(tracker.deps.db, workspaceId, {
    frequency: 'daily',
    sendHour: 8,
    weekday: 1,
    emailEnabled: true,
    emailAddress: 'owner@example.test',
    slackEnabled: true,
    slackWebhookEncrypted: encryptSecret(WEBHOOK, tracker.deps.env.APP_SECRET),
    emailWatermarkAt: START,
    slackWatermarkAt: START,
    ...values,
  });
}

function newCreative(observedAt: number, title = 'Summer sale'): void {
  seedCreativeEvent(tracker.deps.db, {
    workspaceId,
    competitorId,
    type: 'creative_started',
    observedAt,
    title,
  });
}

function deliveries() {
  return tracker.deps.db.select().from(digestDelivery).all();
}

beforeEach(() => start());

afterEach(() => {
  tracker.cleanup();
});

describe('a digest', () => {
  it('goes out by email and by Slack, one each, for a competitor that changed', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 8, 0));

    expect(tracker.test.mailbox).toHaveLength(1);
    expect(tracker.test.mailbox[0]).toMatchObject({ to: 'owner@example.test', from: MAIL.MAIL_FROM });
    expect(tracker.test.mailbox[0]?.text).toContain('New ad: Summer sale');
    expect(webhook.posts).toHaveLength(1);
    expect(webhook.posts[0]?.url).toBe(WEBHOOK);
    expect(webhook.posts[0]?.text).toContain('New ad: Summer sale');
    expect(deliveries().map((row) => [row.channel, row.state]).sort()).toEqual([
      ['email', 'sent'],
      ['slack', 'sent'],
    ]);
  });

  it('lists a price change that a refresh found, with the price before and after, in the next digest', async () => {
    const pack = 'https://north-peak.example/products/pack';
    const sell = (price: string) => {
      tracker.fake.failProduct(pack, null);
      tracker.fake.setProduct(rawProduct({ url: pack, variants: [{ id: '44000000000901', price }] }));
    };
    tracker.fake.setPage(NORTH_PEAK, {
      live: [rawCreative({ ...northPeak, id: '880000000001', linkUrl: pack })],
    });
    sell('60.00');
    await tracker.refresh(competitorId);
    configure({ emailWatermarkAt: tracker.clock.now(), slackWatermarkAt: tracker.clock.now() });

    sell('48.00');
    await tracker.refreshNextDay(competitorId);
    await task.run(at(2026, 11, 12, 8, 0));

    const mail = tracker.test.mailbox[0]?.text ?? '';
    expect(mail).toContain('North Peak');
    expect(mail).toContain('from 60.00 to 48.00 USD');
    expect(webhook.posts[0]?.text).toContain('from 60.00 to 48.00 USD');
  });

  it('holds no baseline event of a first load', async () => {
    tracker.fake.setPage(NORTH_PEAK, { live: [rawCreative({ ...northPeak, id: '880000000001' })] });
    configure({ emailWatermarkAt: tracker.clock.now() - HOUR_MS, slackWatermarkAt: tracker.clock.now() - HOUR_MS });
    await tracker.refresh(competitorId);
    expect(tracker.events(competitorId).length).toBeGreaterThan(0);

    await task.run(at(2026, 11, 11, 8, 0));

    expect(tracker.test.mailbox).toEqual([]);
    expect(webhook.posts).toEqual([]);
  });

  it('is not sent when nothing changed and nothing is stale, and the watermark stays', async () => {
    configure();

    await task.run(at(2026, 11, 10, 8, 0));
    await task.run(at(2026, 11, 10, 8, 1));

    expect(tracker.test.mailbox).toEqual([]);
    expect(webhook.posts).toEqual([]);
    expect(deliveries()).toEqual([]);
    expect(digestSettingsOf(tracker.deps.db, workspaceId)).toMatchObject({
      emailWatermarkAt: START,
      slackWatermarkAt: START,
    });
  });

  it('moves the watermark of each channel to the send time', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 8, 0));

    expect(digestSettingsOf(tracker.deps.db, workspaceId)).toMatchObject({
      emailWatermarkAt: at(2026, 11, 10, 8),
      slackWatermarkAt: at(2026, 11, 10, 8),
    });
  });

  it('holds what was observed after the send time for the next digest', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3), 'Before the send time');
    newCreative(at(2026, 11, 10, 8, 30), 'After the send time');

    await task.run(at(2026, 11, 10, 9));
    await task.run(at(2026, 11, 11, 8));

    expect(tracker.test.mailbox).toHaveLength(2);
    expect(tracker.test.mailbox[0]?.text).toContain('Before the send time');
    expect(tracker.test.mailbox[0]?.text).not.toContain('After the send time');
    expect(tracker.test.mailbox[1]?.text).toContain('After the send time');
  });

  it('starts counting at the first tick that finds a channel on, and sends nothing from before', async () => {
    configure({ emailWatermarkAt: null, slackWatermarkAt: null });
    newCreative(at(2026, 11, 10, 3), 'From before the channel was on');

    await task.run(at(2026, 11, 10, 8, 0));
    expect(tracker.test.mailbox).toEqual([]);
    expect(webhook.posts).toEqual([]);
    expect(digestSettingsOf(tracker.deps.db, workspaceId)).toMatchObject({
      emailWatermarkAt: at(2026, 11, 10, 8),
      slackWatermarkAt: at(2026, 11, 10, 8),
    });

    newCreative(at(2026, 11, 10, 20), 'From after');
    await task.run(at(2026, 11, 11, 8));

    expect(tracker.test.mailbox).toHaveLength(1);
    expect(tracker.test.mailbox[0]?.text).toContain('From after');
    expect(tracker.test.mailbox[0]?.text).not.toContain('From before');
  });

  it('is not sent while the frequency is off, and not to a channel that is off', async () => {
    configure({ frequency: 'off' });
    newCreative(at(2026, 11, 10, 3));
    await task.run(at(2026, 11, 10, 8));
    expect(tracker.test.mailbox).toEqual([]);
    expect(webhook.posts).toEqual([]);

    configure({ frequency: 'daily', emailEnabled: false });
    await task.run(at(2026, 11, 10, 8, 1));
    expect(tracker.test.mailbox).toEqual([]);
    expect(webhook.posts).toHaveLength(1);
  });

  it('has links that all start with the address of the app', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 8));

    const text = `${tracker.test.mailbox[0]?.text}\n${webhook.posts[0]?.text}`;
    const links = text.match(/https?:\/\/[^\s>|]+/g) ?? [];
    expect(links.length).toBeGreaterThan(1);
    for (const link of links) expect(link.startsWith(`${APP_URL}/`)).toBe(true);
  });
});

describe('the send time', () => {
  it('is not reached before the hour in the time zone of the workspace, and is at the hour', async () => {
    setTimeZone(tracker.deps.db, workspaceId, 'Europe/Lisbon');
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 7, 59));
    expect(tracker.test.mailbox).toEqual([]);
    await task.run(at(2026, 11, 10, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);
  });

  it('is 08:00 local time on a day before a clock change and on a day after it', async () => {
    // Lisbon moves to summer time on 29 March 2026: 08:00 is 08:00 UTC before and 07:00 UTC after.
    setTimeZone(tracker.deps.db, workspaceId, 'Europe/Lisbon');
    configure({ emailWatermarkAt: at(2026, 3, 27), slackWatermarkAt: at(2026, 3, 27) });
    newCreative(at(2026, 3, 27, 12), 'Before the change');

    await task.run(at(2026, 3, 28, 7, 59));
    expect(tracker.test.mailbox).toEqual([]);
    await task.run(at(2026, 3, 28, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);

    newCreative(at(2026, 3, 29, 12), 'After the change');
    await task.run(at(2026, 3, 30, 6, 59));
    expect(tracker.test.mailbox).toHaveLength(1);
    await task.run(at(2026, 3, 30, 7, 0));
    expect(tracker.test.mailbox).toHaveLength(2);
    expect(tracker.test.mailbox[1]?.text).toContain('After the change');
  });

  it('is on the weekday of a weekly digest and on no other day', async () => {
    // 9 November 2026 is a Monday.
    configure({ frequency: 'weekly', weekday: 1, emailWatermarkAt: at(2026, 11, 1), slackWatermarkAt: at(2026, 11, 1) });
    newCreative(at(2026, 11, 6, 12), 'Of the week');

    for (const day of [3, 4, 5, 6, 7, 8]) {
      await task.run(at(2026, 11, day, 8, 0));
      await task.run(at(2026, 11, day, 8, 30));
    }
    expect(tracker.test.mailbox).toEqual([]);

    await task.run(at(2026, 11, 9, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);

    newCreative(at(2026, 11, 9, 12), 'Of the next week');
    for (const day of [10, 11, 12, 13, 14, 15]) await task.run(at(2026, 11, day, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);

    await task.run(at(2026, 11, 16, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(2);
    expect(tracker.test.mailbox[1]?.text).toContain('Of the next week');
  });

  it('is only one digest for each channel when the task is called twice in the same minute', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    await Promise.all([task.run(at(2026, 11, 10, 8, 0)), task.run(at(2026, 11, 10, 8, 0))]);
    await task.run(at(2026, 11, 10, 8, 0));

    expect(tracker.test.mailbox).toHaveLength(1);
    expect(webhook.posts).toHaveLength(1);
  });

  it('is missed, and not sent late, when the task finds it long over', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 14, 0));
    expect(tracker.test.mailbox).toEqual([]);

    // The events wait for the next digest.
    await task.run(at(2026, 11, 11, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);
    expect(tracker.test.mailbox[0]?.text).toContain('Summer sale');
  });
});

describe('a competitor that is stale', () => {
  function makeStale(): void {
    tracker.deps.db
      .update(competitor)
      .set({ missedRuns: 2, lastSuccessAt: at(2026, 11, 8, 8) })
      .where(eq(competitor.id, competitorId))
      .run();
  }

  it('makes one digest for three days with no change, not three', async () => {
    configure();
    makeStale();

    for (const day of [10, 11, 12]) await task.run(at(2026, 11, day, 8, 0));

    expect(tracker.test.mailbox).toHaveLength(1);
    expect(webhook.posts).toHaveLength(1);
    expect(tracker.test.mailbox[0]?.text).toContain('The last complete refresh was on 8 Nov 2026');
  });

  it('makes a new digest when it has refreshed and turned stale again', async () => {
    configure();
    makeStale();
    await task.run(at(2026, 11, 10, 8, 0));

    tracker.deps.db
      .update(competitor)
      .set({ missedRuns: 2, lastSuccessAt: at(2026, 11, 11, 9) })
      .where(eq(competitor.id, competitorId))
      .run();
    await task.run(at(2026, 11, 12, 8, 0));

    expect(tracker.test.mailbox).toHaveLength(2);
    expect(tracker.test.mailbox[1]?.text).toContain('The last complete refresh was on 11 Nov 2026');
  });

  it('is told once to each channel, also when one channel failed the first time', async () => {
    configure();
    makeStale();
    webhook.answer.status = 500;

    await task.run(at(2026, 11, 10, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);

    webhook.answer.status = 200;
    await task.run(at(2026, 11, 10, 8, 1));
    expect(webhook.posts).toHaveLength(2);
    expect(webhook.posts[1]?.text).toContain('Not up to date');
    expect(tracker.test.mailbox).toHaveLength(1);

    for (const day of [11, 12]) await task.run(at(2026, 11, day, 8, 0));
    expect(tracker.test.mailbox).toHaveLength(1);
    expect(webhook.posts).toHaveLength(2);
  });
});

describe('a send that fails', () => {
  it('leaves the watermark, records the failure, and sends the same events at the next tick', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));
    const sent: MailMessage[] = [];
    const working = tracker.deps.sendMail as SendMail;
    mailer = async () => {
      throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:587'), { code: 'ECONNECTION' });
    };

    await task.run(at(2026, 11, 10, 8, 0));

    expect(digestSettingsOf(tracker.deps.db, workspaceId).emailWatermarkAt).toBe(START);
    const failed = deliveries().find((row) => row.channel === 'email');
    expect(failed).toMatchObject({ state: 'failed', failureKind: 'unreachable', watermarkAt: at(2026, 11, 10, 8) });
    expect(failed?.sentAt).toBeNull();
    expect(JSON.stringify(failed)).not.toContain('ECONNREFUSED');
    // The other channel was not held back.
    expect(webhook.posts).toHaveLength(1);

    mailer = async (message) => {
      sent.push(message);
      await working(message);
    };
    await task.run(at(2026, 11, 10, 8, 1));

    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('New ad: Summer sale');
    expect(digestSettingsOf(tracker.deps.db, workspaceId).emailWatermarkAt).toBe(at(2026, 11, 10, 8));
    // One row for the digest of one send time: it turned from failed to sent.
    expect(deliveries().filter((row) => row.channel === 'email')).toMatchObject([{ state: 'sent', failureKind: null }]);
    // Slack had its digest already.
    expect(webhook.posts).toHaveLength(1);
  });

  it('marks a webhook that answers 404 as refused, keeps the watermark, and keeps nothing of the answer', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));
    webhook.answer.status = 404;
    webhook.answer.body = 'no_service';

    await task.run(at(2026, 11, 10, 8, 0));

    expect(digestSettingsOf(tracker.deps.db, workspaceId).slackWatermarkAt).toBe(START);
    const failed = deliveries().find((row) => row.channel === 'slack');
    expect(failed).toMatchObject({ state: 'failed', failureKind: 'refused' });
    expect(JSON.stringify(deliveries())).not.toContain('no_service');
    expect(tracker.test.mailbox).toHaveLength(1);
  });

  it('is tried again at every tick until it goes through, with one record for the digest', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));
    webhook.answer.status = 500;

    for (const minute of [0, 1, 2]) await task.run(at(2026, 11, 10, 8, minute));
    expect(webhook.posts).toHaveLength(3);
    expect(deliveries().filter((row) => row.channel === 'slack')).toHaveLength(1);

    webhook.answer.status = 200;
    await task.run(at(2026, 11, 10, 8, 3));

    expect(webhook.posts).toHaveLength(4);
    expect(deliveries().filter((row) => row.channel === 'slack')).toMatchObject([{ state: 'sent' }]);
    await task.run(at(2026, 11, 10, 8, 4));
    expect(webhook.posts).toHaveLength(4);
  });

  it.each([
    ['a redirect, which is not followed', { status: 302, headers: { location: 'https://evil.example/' } }, 'refused'],
    ['a rate limit', { status: 429 }, 'rate_limited'],
  ])('is %s', async (_name, answer, kind) => {
    configure();
    newCreative(at(2026, 11, 10, 3));
    Object.assign(webhook.answer, { headers: {}, ...answer });

    await task.run(at(2026, 11, 10, 8, 0));

    expect(deliveries().find((row) => row.channel === 'slack')).toMatchObject({ state: 'failed', failureKind: kind });
    expect(webhook.posts).toHaveLength(1);
    expect(webhook.posts[0]?.init.redirect).toBe('manual');
  });

  it('is unreachable when the webhook cannot be reached and timeout when it does not answer in time', async () => {
    configure();
    newCreative(at(2026, 11, 10, 3));

    webhook.answer.error = new TypeError('fetch failed');
    await task.run(at(2026, 11, 10, 8, 0));
    expect(deliveries().find((row) => row.channel === 'slack')?.failureKind).toBe('unreachable');

    webhook.answer.error = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    await task.run(at(2026, 11, 10, 8, 1));
    expect(deliveries().find((row) => row.channel === 'slack')?.failureKind).toBe('timeout');
  });

  it('is recorded as an address that cannot be read when the stored webhook address no longer decrypts', async () => {
    configure({ slackWebhookEncrypted: encryptSecret(WEBHOOK, 'a different secret that is long enough to use') });
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 8, 0));

    expect(deliveries().find((row) => row.channel === 'slack')).toMatchObject({
      state: 'failed',
      failureKind: 'address_unreadable',
    });
    expect(webhook.posts).toEqual([]);
  });
});

describe('text that a competitor wrote', () => {
  it('arrives as plain text in the Slack message and in the email', async () => {
    configure();
    for (const title of ['Now <!channel> only', 'Read <https://evil.example|our terms>', '<script>alert(1)</script>']) {
      newCreative(at(2026, 11, 10, 3), title);
    }

    await task.run(at(2026, 11, 10, 8, 0));

    const slack = webhook.posts[0]?.text ?? '';
    expect(slack).toContain('Now &lt;!channel&gt; only');
    expect(slack).toContain('Read &lt;https://evil.example|our terms&gt;');
    expect(slack).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(slack).not.toContain('<!channel>');
    expect(slack).not.toContain('<https://evil.example|our terms>');
    const mail = tracker.test.mailbox[0]?.text ?? '';
    expect(mail).toContain('Now <!channel> only');
    expect(mail).toContain('<script>alert(1)</script>');
  });
});

describe('a server with no mail server', () => {
  beforeEach(async () => {
    tracker.cleanup();
    await start({});
  });

  it('skips the email channel and still sends to Slack', async () => {
    expect(tracker.deps.sendMail).toBeUndefined();
    configure();
    newCreative(at(2026, 11, 10, 3));

    await task.run(at(2026, 11, 10, 8, 0));

    expect(webhook.posts).toHaveLength(1);
    expect(deliveries().map((row) => row.channel)).toEqual(['slack']);
    expect(digestSettingsOf(tracker.deps.db, workspaceId).emailWatermarkAt).toBe(START);
  });
});

describe('the workspaces', () => {
  it('each get their own digest, and no event of one reaches the other', async () => {
    const other = await signUp(tracker.deps);
    const otherCompetitor = tracker.follow({ pageId: '700100200777', pageName: 'Other Peak', store: 'other.example' });
    // `follow` adds to the first user's workspace, so the other one gets its own competitor by hand.
    tracker.deps.db
      .update(competitor)
      .set({ workspaceId: other.workspaceId })
      .where(eq(competitor.id, otherCompetitor))
      .run();
    configure();
    seedDigestSettings(tracker.deps.db, other.workspaceId, {
      frequency: 'daily',
      sendHour: 8,
      emailEnabled: true,
      emailAddress: 'second@example.test',
      emailWatermarkAt: START,
    });
    newCreative(at(2026, 11, 10, 3), 'First workspace only');
    seedCreativeEvent(tracker.deps.db, {
      workspaceId: other.workspaceId,
      competitorId: otherCompetitor,
      type: 'creative_started',
      observedAt: at(2026, 11, 10, 3),
      title: 'Second workspace only',
    });

    await task.run(at(2026, 11, 10, 8, 0));

    const byAddress = new Map(tracker.test.mailbox.map((mail) => [mail.to, mail.text]));
    expect(byAddress.get('owner@example.test')).toContain('First workspace only');
    expect(byAddress.get('owner@example.test')).not.toContain('Second workspace only');
    expect(byAddress.get('second@example.test')).toContain('Second workspace only');
    expect(byAddress.get('second@example.test')).not.toContain('First workspace only');
    expect(
      tracker.deps.db
        .select()
        .from(digestDelivery)
        .where(and(eq(digestDelivery.workspaceId, other.workspaceId), eq(digestDelivery.channel, 'slack')))
        .all(),
    ).toEqual([]);
  });
});
