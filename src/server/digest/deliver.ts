// Sending digests. A scheduler task looks at every workspace with a digest
// on, works out the send time it is now past, and sends each channel the
// events observed since that channel's last digest.
//
// Each channel has a watermark, the send time its last digest covered. A
// digest for a send time is due when the channel's watermark is older than
// that send time. The watermark moves only after the send went through, so a
// send that fails is due again at the next tick, with the same events. A tick
// that finds nothing to say sends nothing and leaves the watermark, and the
// events stay for the next send time.
//
// A digest is sent at its send time or soon after. When the server was down
// or the sends kept failing for longer than the grace period, the digest of
// that send time is dropped and its events go out with the next one.

import { and, eq, inArray, isNull, lt, ne, or } from 'drizzle-orm';
import { HOUR_MS } from '../../shared/time';
import type { DigestFailureKind } from '../../shared/types';
import type { AppDeps } from '../app';
import { writeTransaction } from '../db/client';
import { decryptSecret, SecretDecryptError } from '../db/crypto';
import { competitor, digestDelivery, digestSettings, workspace } from '../db/schema';
import type { TickTask } from '../scheduler/scheduler';
import { buildDigest, type Digest, type DigestFrequency } from './build';
import { renderEmail } from './email';
import { postToSlack, renderSlack } from './slack';

export type DigestChannel = 'email' | 'slack';

/** How long after its send time a digest is still sent or tried again. */
export const DIGEST_GRACE_MS = 3 * HOUR_MS;

export type DigestDeps = Pick<AppDeps, 'db' | 'env' | 'sendMail'>;

export interface DigestOptions {
  /** What posts to Slack. A test passes a fake, and the server uses `fetch`. */
  fetch?: typeof fetch;
}

// What the settings of a workspace say about one send time.
interface Schedule {
  timeZone: string;
  sendHour: number;
  frequency: DigestFrequency;
  /** 1 is Monday and 7 is Sunday. */
  weekday: number;
}

interface LocalTime {
  year: number;
  month: number;
  day: number;
  hour: number;
}

function localTime(time: number, timeZone: string): LocalTime & { second: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(time);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

/** How far ahead of UTC the time zone is at this moment, in milliseconds. */
function offsetAt(time: number, timeZone: string): number {
  const local = localTime(time, timeZone);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  return asUtc - Math.floor(time / 1000) * 1000;
}

/**
 * The moment at which a clock in the time zone shows this date and hour. The
 * offset is read at the guess and again at the moment it gives, so a date
 * across a clock change gets the offset that holds at that hour.
 */
function zonedMoment(day: Date, hour: number, timeZone: string): number {
  const guess = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour);
  const first = guess - offsetAt(guess, timeZone);
  const second = guess - offsetAt(first, timeZone);
  return second;
}

/**
 * The latest send time that is not after `now`: today's hour in the time
 * zone for a daily digest once that hour has come, and the day before's
 * until then. A weekly digest uses the latest day with its weekday. The hour
 * is read on the clock of the time zone, so a clock change does not move it.
 */
export function latestSendTime(now: number, schedule: Schedule): number {
  const local = localTime(now, schedule.timeZone);
  // A calendar day is carried as a UTC date, which has no clock changes to trip over.
  const day = new Date(Date.UTC(local.year, local.month - 1, local.day));
  if (local.hour < schedule.sendHour) day.setUTCDate(day.getUTCDate() - 1);
  if (schedule.frequency === 'weekly') {
    const isoWeekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
    day.setUTCDate(day.getUTCDate() - ((isoWeekday - schedule.weekday + 7) % 7));
  }
  return zonedMoment(day, schedule.sendHour, schedule.timeZone);
}

/** The kind of failure a mail error is. The text of the error is never kept. */
function mailFailureKind(error: unknown): DigestFailureKind {
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout';
  if (code === 'EAUTH' || code === 'EENVELOPE' || code === 'EMESSAGE' || code === 'EPROTOCOL') return 'refused';
  return 'unreachable';
}

type SendResult = { ok: true } | { ok: false; kind: DigestFailureKind };

interface Job {
  workspaceId: string;
  channel: DigestChannel;
  schedule: Schedule;
  settings: typeof digestSettings.$inferSelect;
  watermark: number;
}

/**
 * The task that sends the digests that are due. It is made once for the
 * server. A tick starts every channel that is due, and keeps a second call
 * for the same channel from starting while the first is still sending.
 */
export function digestTask(deps: DigestDeps, options: DigestOptions = {}): TickTask {
  const { db, env, sendMail } = deps;
  const inFlight = new Set<string>();

  async function send(job: Job, digest: Digest): Promise<SendResult> {
    if (job.channel === 'email') {
      const address = job.settings.emailAddress;
      if (!sendMail || !address) return { ok: false, kind: 'refused' };
      try {
        await sendMail({ to: address, ...renderEmail(digest) });
        return { ok: true };
      } catch (error) {
        return { ok: false, kind: mailFailureKind(error) };
      }
    }
    let address: string;
    try {
      address = decryptSecret(job.settings.slackWebhookEncrypted ?? '', env.APP_SECRET);
    } catch (error) {
      if (error instanceof SecretDecryptError) return { ok: false, kind: 'address_unreadable' };
      throw error;
    }
    return postToSlack(address, renderSlack(digest), options.fetch);
  }

  /** Writes what a send came to: the delivery row, and on success the watermark and the stale notices. */
  function record(job: Job, digest: Digest, sendTime: number, now: number, result: SendResult): void {
    writeTransaction(db, (tx) => {
      const values = result.ok
        ? { state: 'sent' as const, failureKind: null, attemptedAt: now, sentAt: now }
        : { state: 'failed' as const, failureKind: result.kind, attemptedAt: now, sentAt: null };
      // The digest of one send time keeps one row, which a retry updates.
      const earlier = tx
        .select({ id: digestDelivery.id })
        .from(digestDelivery)
        .where(
          and(
            eq(digestDelivery.workspaceId, job.workspaceId),
            eq(digestDelivery.channel, job.channel),
            eq(digestDelivery.watermarkAt, sendTime),
            eq(digestDelivery.state, 'failed'),
          ),
        )
        .get();
      if (earlier) {
        tx.update(digestDelivery).set(values).where(eq(digestDelivery.id, earlier.id)).run();
      } else {
        tx.insert(digestDelivery)
          .values({ workspaceId: job.workspaceId, channel: job.channel, watermarkAt: sendTime, ...values })
          .run();
      }
      if (!result.ok) return;

      tx.update(digestSettings)
        .set(job.channel === 'email' ? { emailWatermarkAt: sendTime } : { slackWatermarkAt: sendTime })
        .where(eq(digestSettings.workspaceId, job.workspaceId))
        .run();
      // A stale competitor that this digest told about is not told about again until it has refreshed.
      if (digest.staleCompetitorIds.length > 0) {
        tx.update(competitor)
          .set({ staleNotifiedAt: sendTime })
          .where(
            and(
              eq(competitor.workspaceId, job.workspaceId),
              inArray(competitor.id, digest.staleCompetitorIds),
              or(isNull(competitor.staleNotifiedAt), lt(competitor.staleNotifiedAt, sendTime)),
            ),
          )
          .run();
      }
    });
  }

  async function runJob(job: Job, now: number): Promise<void> {
    const sendTime = latestSendTime(now, job.schedule);
    if (sendTime > now || now - sendTime >= DIGEST_GRACE_MS || job.watermark >= sendTime) return;

    const key = `${job.workspaceId}:${job.channel}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      const digest = buildDigest(db, {
        workspaceId: job.workspaceId,
        appUrl: env.APP_URL,
        timeZone: job.schedule.timeZone,
        frequency: job.schedule.frequency,
        after: job.watermark,
        until: sendTime,
      });
      if (!digest) return;
      record(job, digest, sendTime, now, await send(job, digest));
    } finally {
      inFlight.delete(key);
    }
  }

  /** Starts the count at `now` for a channel that has never had a digest, so no event from before it was on goes out. */
  function startCount(workspaceId: string, channel: DigestChannel, now: number): void {
    db.update(digestSettings)
      .set(channel === 'email' ? { emailWatermarkAt: now } : { slackWatermarkAt: now })
      .where(
        and(
          eq(digestSettings.workspaceId, workspaceId),
          isNull(channel === 'email' ? digestSettings.emailWatermarkAt : digestSettings.slackWatermarkAt),
        ),
      )
      .run();
  }

  return {
    name: 'digests',
    async run(now) {
      const rows = db
        .select({ settings: digestSettings, timeZone: workspace.timeZone })
        .from(digestSettings)
        .innerJoin(workspace, eq(workspace.id, digestSettings.workspaceId))
        .where(ne(digestSettings.frequency, 'off'))
        .all();

      const jobs: Promise<void>[] = [];
      for (const { settings, timeZone } of rows) {
        if (settings.frequency === 'off') continue;
        const schedule: Schedule = {
          timeZone,
          sendHour: settings.sendHour,
          frequency: settings.frequency,
          weekday: settings.weekday,
        };
        const channels: { channel: DigestChannel; on: boolean; watermark: number | null }[] = [
          {
            channel: 'email',
            // Without a mail server the channel is skipped, and the settings say so.
            on: settings.emailEnabled && settings.emailAddress !== null && sendMail !== undefined,
            watermark: settings.emailWatermarkAt,
          },
          {
            channel: 'slack',
            on: settings.slackEnabled && settings.slackWebhookEncrypted !== null,
            watermark: settings.slackWatermarkAt,
          },
        ];
        for (const { channel, on, watermark } of channels) {
          if (!on) continue;
          if (watermark === null) {
            startCount(settings.workspaceId, channel, now);
            continue;
          }
          jobs.push(runJob({ workspaceId: settings.workspaceId, channel, schedule, settings, watermark }, now));
        }
      }

      // Every channel is waited for, so one that throws does not leave the others unwatched.
      const results = await Promise.allSettled(jobs);
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
    },
  };
}
