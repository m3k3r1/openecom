// The settings of a workspace, under /api/settings: its name and time zone,
// and its API key for the data source. Every route needs a session.
//
// The key is stored encrypted and never comes back out. A read of the
// settings carries a mask of it and nothing else.

import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { dataSourceName } from '../../shared/name';
import type { KeySavedResponse, SettingsResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { writeTransaction } from '../db/client';
import { decryptSecret, encryptSecret, maskSecret } from '../db/crypto';
import { workspace } from '../db/schema';
import { accountAnswered } from '../scheduler/credit-state';
import { KeyRefusedError } from '../vexqo/errors';
import type { RequestContext, VexqoAccount } from '../vexqo/types';
import { answerProblems, RequestProblem, readBody } from './problems';

/**
 * Whether the text names a time zone of the IANA database. The runtime knows
 * that database. It also takes an offset such as `+02:00`, which is no name
 * and follows no daylight saving, so only text that starts with a letter is tried.
 */
function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// Each message below continues a sentence that starts with the field's name.
const keyBody = z.object({
  key: z
    .string({ error: 'must be text' })
    .trim()
    .min(1, { error: 'must not be empty' })
    .max(500, { error: 'is too long' }),
});

const changeBody = z.object({
  name: z
    .string({ error: 'must be text' })
    .trim()
    .min(1, { error: 'must not be empty' })
    .max(200, { error: 'is too long' })
    .optional(),
  timeZone: z
    .string({ error: 'must be text' })
    .refine(isTimeZone, { error: 'must be an IANA time zone name, such as Europe/Lisbon' })
    .optional(),
});

export function settingsRoutes({ db, env, sendMail, vexqo }: Pick<AppDeps, 'db' | 'env' | 'sendMail' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems());

  function settingsOf(workspaceId: string): SettingsResponse {
    const row = db.select().from(workspace).where(eq(workspace.id, workspaceId)).get();
    if (!row) throw new Error(`The session's workspace ${workspaceId} does not exist`);
    const key = row.vexqoKeyEncrypted === null ? null : decryptSecret(row.vexqoKeyEncrypted, env.APP_SECRET);
    return {
      workspace: { name: row.name, timeZone: row.timeZone },
      key: { stored: key !== null, mask: key === null ? null : maskSecret(key) },
      creditState: row.creditState,
      creditsNeeded: row.creditsNeeded,
      mailConfigured: sendMail !== undefined,
    };
  }

  /**
   * Turns a request about the workspace's own key down on the hosted version.
   * There the key is the server's, and so is the state of its account.
   */
  function refuseOnHosted(): void {
    if (env.APP_MODE === 'selfhost') return;
    throw new RequestProblem({
      code: 'SELF_HOSTED_ONLY',
      message: `The hosted version uses the server's ${dataSourceName} key, so a workspace has none of its own.`,
    });
  }

  routes.get('/', requireSession, (c) => c.json(settingsOf(currentWorkspaceId(c))));

  routes.patch('/', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const changes = await readBody(c, changeBody);
    if (changes.name !== undefined || changes.timeZone !== undefined) {
      db.update(workspace)
        .set({ name: changes.name, timeZone: changes.timeZone })
        .where(eq(workspace.id, workspaceId))
        .run();
    }
    return c.json(settingsOf(workspaceId));
  });

  // Saves the key a self-hosted workspace reaches the data source with. The
  // data source is asked about the key first, with a read of its account,
  // which costs nothing. Only a key it accepts is stored.
  routes.put('/key', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    refuseOnHosted();
    const { key } = await readBody(c, keyBody);

    const context: RequestContext = { workspaceId, actor: { kind: 'user' } };
    let account: VexqoAccount;
    try {
      account = await vexqo.clientForKey(key, context).readAccount(context);
    } catch (error) {
      if (!(error instanceof KeyRefusedError)) throw error;
      throw new RequestProblem({
        code: 'KEY_REFUSED',
        message:
          `${dataSourceName} refused this API key, so it was not saved. ` +
          'Check that it is the whole key and that its account is active.',
      });
    }

    const now = Date.now();
    const standing = writeTransaction(db, (tx) => {
      tx.update(workspace)
        .set({ vexqoKeyEncrypted: encryptSecret(key, env.APP_SECRET) })
        .where(eq(workspace.id, workspaceId))
        .run();
      // The account just answered, which ends a refused key at once.
      return accountAnswered(tx, workspaceId, account, now);
    });
    return c.json({
      key: { stored: true, mask: maskSecret(key) },
      plan: account.plan,
      balance: account.balance,
      ...standing,
    } satisfies KeySavedResponse);
  });

  routes.delete('/key', requireSession, (c) => {
    const workspaceId = currentWorkspaceId(c);
    refuseOnHosted();
    db.update(workspace)
      // The state said what the account of this key could pay for, so it goes with the key.
      .set({ vexqoKeyEncrypted: null, creditState: 'ok', creditsNeeded: null, creditStateAt: Date.now() })
      .where(eq(workspace.id, workspaceId))
      .run();
    return c.body(null, 204);
  });

  return routes;
}
