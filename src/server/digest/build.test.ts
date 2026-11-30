// What goes into a digest: which events, how they are grouped and capped, when
// a stale competitor gets a line, and how the lines read in an email and in a
// Slack message.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_API_KEY } from '../../../test/fake-vexqo';
import { seedCreativeEvent, seedProductEvent } from '../../../test/digest';
import { signUp } from '../../../test/helpers';
import { DAY_MS, HOUR_MS, startTracker, type TrackerTest } from '../../../test/tracker';
import { competitor, refreshRun } from '../db/schema';
import { type Digest, MAX_LINES_PER_COMPETITOR, buildDigest } from './build';
import { renderEmail } from './email';
import { renderSlack } from './slack';

const APP_URL = 'https://app.example';
const HOSTED = { APP_MODE: 'hosted', APP_URL, VEXQO_API_KEY: FAKE_API_KEY };

let tracker: TrackerTest;
let workspaceId: string;
let competitorId: string;
/** The time a digest of the tests reaches up to. */
let until: number;
/** The time the previous digest reached up to. */
let after: number;

beforeEach(async () => {
  tracker = await startTracker(HOSTED);
  workspaceId = tracker.user.workspaceId;
  competitorId = tracker.follow();
  until = tracker.clock.now();
  after = until - DAY_MS;
});

afterEach(() => {
  tracker.cleanup();
});

function build(overrides: Partial<Parameters<typeof buildDigest>[1]> = {}): Digest | null {
  return buildDigest(tracker.deps.db, {
    workspaceId,
    appUrl: APP_URL,
    timeZone: 'UTC',
    frequency: 'daily',
    after,
    until,
    ...overrides,
  });
}

function makeStale(id = competitorId, values: Partial<typeof competitor.$inferInsert> = {}): void {
  tracker.deps.db
    .update(competitor)
    .set({ missedRuns: 2, lastSuccessAt: Date.UTC(2026, 10, 7, 8), ...values })
    .where(eq(competitor.id, id))
    .run();
}

describe('the events of a digest', () => {
  it('waits for a refresh so events arriving later cannot fall behind the watermark', () => {
    const { db } = tracker.deps;
    const run = db.insert(refreshRun).values({ competitorId, kind: 'refresh', state: 'running', startedAt: until - HOUR_MS, actorKind: 'schedule' }).returning().get();
    seedCreativeEvent(db, { workspaceId, competitorId, type: 'creative_started', observedAt: until - HOUR_MS });
    expect(build()).toBeNull();
    seedCreativeEvent(db, { workspaceId, competitorId, type: 'creative_stopped', observedAt: until - HOUR_MS });
    db.update(refreshRun).set({ state: 'complete', finishedAt: until + HOUR_MS }).where(eq(refreshRun.id, run.id)).run();
    expect(build()?.eventCount).toBe(2);
  });
  it('list a price change since the last digest under its competitor, with the price before and after', () => {
    seedProductEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'price_changed',
      observedAt: until - HOUR_MS,
      title: 'Trail Pack',
      before: { currency: 'USD', lowestPrice: '60.00' },
      after: { currency: 'USD', lowestPrice: '48.00' },
    });

    const digest = build();

    expect(digest?.sections.map((section) => section.name)).toEqual(['North Peak']);
    const email = renderEmail(digest as Digest);
    expect(email.text).toContain('North Peak');
    expect(email.text).toContain('Trail Pack');
    expect(email.text).toContain('from 60.00 to 48.00 USD');
  });

  it('leave out the baseline events of a first load', () => {
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'Loaded on the first day',
      isBaseline: true,
    });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_stopped',
      observedAt: until - HOUR_MS,
      title: 'Stopped before the first day',
      isBaseline: true,
    });

    expect(build()).toBeNull();
  });

  it('leave out what was observed up to the last digest, and what was observed after the send time', () => {
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: after,
      title: 'Already sent',
    });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until + 1,
      title: 'For the next digest',
    });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until,
      title: 'In this digest',
    });

    const text = renderEmail(build() as Digest).text;

    expect(text).toContain('In this digest');
    expect(text).not.toContain('Already sent');
    expect(text).not.toContain('For the next digest');
  });

  it('are nothing to send when no event and no stale competitor is left', () => {
    expect(build()).toBeNull();
  });

  it('say what a new ad, a stopped ad and an availability change were', () => {
    const { db } = tracker.deps;
    seedCreativeEvent(db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - 5 * HOUR_MS,
      title: null,
      text: 'Summer sale on every trail pack in the shop, this week only. '.repeat(4),
    });
    seedCreativeEvent(db, {
      workspaceId,
      competitorId,
      type: 'creative_stopped',
      observedAt: until - 4 * HOUR_MS,
      happenedAt: until - 4 * HOUR_MS,
      startedAt: until - 4 * HOUR_MS - 12 * DAY_MS,
      title: 'Spring clearance',
    });
    seedProductEvent(db, {
      workspaceId,
      competitorId,
      type: 'availability_changed',
      observedAt: until - 3 * HOUR_MS,
      title: 'Trail Pack',
      before: { available: true, state: 'available' },
      after: { available: false, state: 'out_of_stock' },
    });

    const text = renderEmail(build() as Digest).text;

    // A new ad shows the start of its text when it has no title.
    expect(text).toMatch(/New ad: Summer sale on every trail pack in the shop, this week only\./);
    expect(text).not.toContain('Summer sale on every trail pack in the shop, this week only. Summer sale on every trail pack in the shop, this week only. Summer');
    expect(text).toContain('Ad stopped after 12 days: Spring clearance');
    expect(text).toContain('Trail Pack is now out of stock');
  });

  it('are capped for each competitor, with a count of the rest', () => {
    for (let count = 0; count < MAX_LINES_PER_COMPETITOR + 14; count += 1) {
      seedCreativeEvent(tracker.deps.db, {
        workspaceId,
        competitorId,
        type: 'creative_started',
        observedAt: until - HOUR_MS - count,
        title: `Ad number ${count}`,
      });
    }

    const text = renderEmail(build() as Digest).text;

    expect(text.match(/New ad:/g)).toHaveLength(MAX_LINES_PER_COMPETITOR);
    expect(text).toContain('and 14 more');
  });

  it('keep the competitors apart, and leave out the events of another workspace', async () => {
    const other = await signUp(tracker.deps);
    const otherCompetitor = tracker.follow({ pageId: '700100200777', pageName: 'Other Peak', store: 'other.example' });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'First competitor ad',
    });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId: otherCompetitor,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'Second competitor ad',
    });
    seedCreativeEvent(tracker.deps.db, {
      workspaceId: other.workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'Leaked ad',
    });

    const digest = build() as Digest;

    expect(digest.sections.map((section) => section.name)).toEqual(['North Peak', 'Other Peak']);
    const text = renderEmail(digest).text;
    expect(text).toContain('First competitor ad');
    expect(text).toContain('Second competitor ad');
    expect(text).not.toContain('Leaked ad');
  });
});

describe('the stale line of a digest', () => {
  it('goes to a competitor that is stale, says since when, and counts as something to send', () => {
    makeStale();

    const digest = build() as Digest;

    expect(digest.staleCompetitorIds).toEqual([competitorId]);
    expect(renderEmail(digest).text).toContain('The last complete refresh was on 7 Nov 2026');
  });

  it('is not repeated once the competitor was told about, until it has refreshed and turned stale again', () => {
    makeStale(competitorId, { staleNotifiedAt: until - DAY_MS });
    expect(build({ after: until - DAY_MS })).toBeNull();

    // It refreshed after the notice, and has missed two runs since.
    makeStale(competitorId, { staleNotifiedAt: until - 3 * DAY_MS, lastSuccessAt: until - 2 * DAY_MS });
    expect((build({ after: until - DAY_MS }) as Digest).staleCompetitorIds).toEqual([competitorId]);
  });

  it('still goes to a channel that the notice has not reached, when another channel carried it', () => {
    makeStale(competitorId, { staleNotifiedAt: until });

    expect((build({ after: until - DAY_MS }) as Digest).staleCompetitorIds).toEqual([competitorId]);
  });

  it('never goes to a competitor that is paused', () => {
    makeStale(competitorId, { state: 'paused' });

    expect(build()).toBeNull();
  });

  it('shares a section with the events of its competitor', () => {
    makeStale();
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'A new one',
    });

    const digest = build() as Digest;

    expect(digest.sections).toHaveLength(1);
    expect(digest.sections[0]?.lines.map((line) => line.kind)).toEqual(['stale', 'started']);
  });
});

describe('the links of a digest', () => {
  it('all start with the address of the app, in the digest, the email and the Slack message', () => {
    makeStale();
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'A new one',
    });
    const digest = build() as Digest;

    const links = [
      ...digest.sections.map((section) => section.link),
      ...(renderEmail(digest).text.match(/https?:\/\/[^\s>|]+/g) ?? []),
      ...(renderSlack(digest).text.match(/https?:\/\/[^\s>|]+/g) ?? []),
    ];

    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const link of links) expect(link.startsWith(`${APP_URL}/`)).toBe(true);
    expect(digest.sections[0]?.link).toBe(`${APP_URL}/competitors/${competitorId}`);
  });

  it('are built from the address of the app, also when it ends in a slash', () => {
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'A new one',
    });

    const digest = build({ appUrl: `${APP_URL}/` }) as Digest;

    expect(digest.sections[0]?.link).toBe(`${APP_URL}/competitors/${competitorId}`);
  });
});

describe('text that a competitor wrote', () => {
  const HOSTILE = [
    'Shipping <!channel> now',
    'Read <https://evil.example|our terms> first',
    '<script>alert(1)</script> & more',
  ];

  beforeEach(() => {
    for (const title of HOSTILE) {
      seedCreativeEvent(tracker.deps.db, {
        workspaceId,
        competitorId,
        type: 'creative_started',
        observedAt: until - HOUR_MS,
        title,
      });
    }
  });

  it('reaches Slack as plain text, with no mention, link or tag left that Slack would act on', () => {
    const { text } = renderSlack(build() as Digest);

    expect(text).toContain('Shipping &lt;!channel&gt; now');
    expect(text).toContain('Read &lt;https://evil.example|our terms&gt; first');
    expect(text).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; more');
    // The only angle brackets left are the digest's own links.
    const brackets = text.match(/<[^>]*>/g) ?? [];
    expect(brackets.length).toBeGreaterThan(0);
    for (const bracket of brackets) expect(bracket.startsWith(`<${APP_URL}/`)).toBe(true);
  });

  it('reaches the email as plain text, as the competitor wrote it', () => {
    const email = renderEmail(build() as Digest);

    expect(email.text).toContain('Shipping <!channel> now');
    expect(email.text).toContain('<script>alert(1)</script> & more');
    // The message is plain text only: it has no HTML part to render.
    expect(Object.keys(email).sort()).toEqual(['subject', 'text']);
  });

  it('cannot add a line to the email, or to the subject, with a line break', () => {
    seedCreativeEvent(tracker.deps.db, {
      workspaceId,
      competitorId,
      type: 'creative_started',
      observedAt: until - HOUR_MS,
      title: 'First line\r\nBcc: someone@evil.example',
    });

    const email = renderEmail(build() as Digest);

    expect(email.text).not.toMatch(/^Bcc:/m);
    expect(email.subject).not.toMatch(/[\r\n]/);
  });
});
