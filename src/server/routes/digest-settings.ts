// The digest settings of a workspace, under /api/settings/digest: how often a
// digest goes out, at which hour, and to which channels. Every route needs a
// session and works on the session's own workspace.
//
// The Slack webhook address is a secret. It is stored encrypted and never
// comes back out: a read carries a mask of it and nothing else.

import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { DigestChannelDelivery, DigestFailureKind, DigestSettingsResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { writeTransaction } from '../db/client';
import { decryptSecret, encryptSecret, maskSecret, SecretDecryptError } from '../db/crypto';
import { digestDelivery, digestSettings, workspace } from '../db/schema';
import type { DigestChannel } from '../digest/deliver';
import { answerProblems, RequestProblem, readBody } from './problems';

/** Every incoming webhook of Slack starts like this. Nothing else is stored as a webhook. */
export const SLACK_WEBHOOK_PREFIX = 'https://hooks.slack.com/services/';

// Each message below continues a sentence that starts with the field's name.
const changeBody = z.object({
  frequency: z.enum(['off', 'daily', 'weekly'], { error: 'must be off, daily or weekly' }).optional(),
  sendHour: z
    .number({ error: 'must be a number' })
    .int({ error: 'must be a whole number' })
    .min(0, { error: 'must be between 0 and 23' })
    .max(23, { error: 'must be between 0 and 23' })
    .optional(),
  weekday: z
    .number({ error: 'must be a number' })
    .int({ error: 'must be a whole number' })
    .min(1, { error: 'must be between 1 (Monday) and 7 (Sunday)' })
    .max(7, { error: 'must be between 1 (Monday) and 7 (Sunday)' })
    .optional(),
  emailEnabled: z.boolean({ error: 'must be true or false' }).optional(),
  // An empty address removes it, and switches the email channel off.
  emailAddress: z
    .union([z.literal(''), z.email({ error: 'must be an email address' }).max(254, { error: 'is too long' })])
    .nullable()
    .optional(),
  slackEnabled: z.boolean({ error: 'must be true or false' }).optional(),
  // Left out, the stored address stays. Empty, it is removed.
  slackWebhook: z.string({ error: 'must be text' }).trim().max(500, { error: 'is too long' }).optional(),
});

function isSlackWebhook(address: string): boolean {
  if (!address.startsWith(SLACK_WEBHOOK_PREFIX) || address.length === SLACK_WEBHOOK_PREFIX.length) return false;
  // Whitespace and control characters have no place in an address.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses
  return !/[\s\u0000-\u001f\u007f]/.test(address);
}

function refuse(message: string): RequestProblem {
  return new RequestProblem({ code: 'INVALID_REQUEST', message });
}

export function digestSettingsRoutes({ db, env, sendMail }: Pick<AppDeps, 'db' | 'env' | 'sendMail'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems());

  function lastDelivery(workspaceId: string, channel: DigestChannel): DigestChannelDelivery | null {
    const row = db
      .select()
      .from(digestDelivery)
      .where(and(eq(digestDelivery.workspaceId, workspaceId), eq(digestDelivery.channel, channel)))
      .orderBy(desc(digestDelivery.attemptedAt))
      .limit(1)
      .get();
    return row
      ? {
          state: row.state,
          // The kind is a short word the server chose. Nothing a remote host answered is stored.
          failureKind: row.failureKind as DigestFailureKind | null,
          attemptedAt: row.attemptedAt,
          sentAt: row.sentAt,
        }
      : null;
  }

  function settingsOf(workspaceId: string): DigestSettingsResponse {
    const owner = db.select({ timeZone: workspace.timeZone }).from(workspace).where(eq(workspace.id, workspaceId)).get();
    if (!owner) throw new Error(`The session's workspace ${workspaceId} does not exist`);
    const row = db.select().from(digestSettings).where(eq(digestSettings.workspaceId, workspaceId)).get();

    let mask: string | null = null;
    if (row?.slackWebhookEncrypted) {
      try {
        mask = maskSecret(decryptSecret(row.slackWebhookEncrypted, env.APP_SECRET));
      } catch (error) {
        if (!(error instanceof SecretDecryptError)) throw error;
        // The address cannot be read any more, but it is stored. Its owner has to enter it again.
        mask = maskSecret('');
      }
    }
    return {
      frequency: row?.frequency ?? 'off',
      sendHour: row?.sendHour ?? 8,
      weekday: row?.weekday ?? 1,
      timeZone: owner.timeZone,
      mailConfigured: sendMail !== undefined,
      email: {
        enabled: row?.emailEnabled ?? false,
        address: row?.emailAddress ?? null,
        lastDelivery: lastDelivery(workspaceId, 'email'),
      },
      slack: {
        enabled: row?.slackEnabled ?? false,
        webhook: { stored: mask !== null, mask },
        lastDelivery: lastDelivery(workspaceId, 'slack'),
      },
    };
  }

  routes.get('/', requireSession, (c) => c.json(settingsOf(currentWorkspaceId(c))));

  routes.put('/', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const changes = await readBody(c, changeBody);

    writeTransaction(db, (tx) => {
      const before = tx.select().from(digestSettings).where(eq(digestSettings.workspaceId, workspaceId)).get();

      const frequency = changes.frequency ?? before?.frequency ?? 'off';

      let emailAddress = before?.emailAddress ?? null;
      let emailEnabled = changes.emailEnabled ?? before?.emailEnabled ?? false;
      if (changes.emailAddress !== undefined) {
        emailAddress = changes.emailAddress === null || changes.emailAddress === '' ? null : changes.emailAddress;
        // An empty address switches the channel off, unless the same save asks for it on: that is refused below.
        if (emailAddress === null && changes.emailEnabled !== true) emailEnabled = false;
      }
      if (emailEnabled && emailAddress === null) throw refuse('emailAddress is needed to switch email digests on.');

      let slackWebhookEncrypted = before?.slackWebhookEncrypted ?? null;
      let slackEnabled = changes.slackEnabled ?? before?.slackEnabled ?? false;
      if (changes.slackWebhook !== undefined) {
        if (changes.slackWebhook === '') {
          slackWebhookEncrypted = null;
          slackEnabled = false;
        } else if (isSlackWebhook(changes.slackWebhook)) {
          slackWebhookEncrypted = encryptSecret(changes.slackWebhook, env.APP_SECRET);
        } else {
          throw refuse(`slackWebhook must be a Slack incoming webhook address, which starts with ${SLACK_WEBHOOK_PREFIX}`);
        }
      }
      if (slackEnabled && slackWebhookEncrypted === null) throw refuse('slackWebhook is needed to switch Slack digests on.');

      // A channel that was off, or whose digests were off, starts counting at
      // the next tick. Otherwise its first digest would hold every event since
      // the last time it was on.
      const wasOn = (channelOn: boolean | undefined) => (before?.frequency ?? 'off') !== 'off' && channelOn === true;
      const emailWatermarkAt =
        !wasOn(before?.emailEnabled) && frequency !== 'off' && emailEnabled ? null : (before?.emailWatermarkAt ?? null);
      const slackWatermarkAt =
        !wasOn(before?.slackEnabled) && frequency !== 'off' && slackEnabled ? null : (before?.slackWatermarkAt ?? null);

      const values = {
        frequency,
        sendHour: changes.sendHour ?? before?.sendHour ?? 8,
        weekday: changes.weekday ?? before?.weekday ?? 1,
        emailEnabled,
        emailAddress,
        slackEnabled,
        slackWebhookEncrypted,
        emailWatermarkAt,
        slackWatermarkAt,
      };
      tx.insert(digestSettings)
        .values({ workspaceId, ...values })
        .onConflictDoUpdate({ target: digestSettings.workspaceId, set: values })
        .run();
    });
    return c.json(settingsOf(workspaceId));
  });

  return routes;
}
