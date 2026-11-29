// The one way the server gets a Vexqo client. A route, the scheduler and an
// agent tool all ask here, so they agree on which key a workspace uses, share
// that key's queue, and leave a usage row for every request.

import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { decryptSecret } from '../db/crypto';
import { workspace } from '../db/schema';
import type { Env } from '../env';
import { recordUsage } from '../usage/ledger';
import { createVexqoClient, type VexqoClient } from './client';
import { createQueueRegistry, type QueueTime, type RequestQueue } from './queue';
import type { RequestContext, SpendGuard, SpendHold } from './types';

/**
 * Makes the spend guard of one client. It gets the context the client is
 * asked for, and returns nothing when it has no limit to keep for that
 * workspace and actor. A guard itself is described at `SpendGuard`.
 */
export type SpendGuardFactory = (context: RequestContext) => SpendGuard | undefined;

/** A client, or the reason there is none. */
export type VexqoClientResult = { ok: true; client: VexqoClient } | { ok: false; reason: 'key_missing' };

export interface VexqoProvider {
  /**
   * The client for the workspace and actor of `context`. Pass the same
   * context to the calls made with it. The reason is `key_missing` when the
   * workspace has stored no key, or on the hosted version when the server
   * has none.
   */
  clientFor(context: RequestContext): VexqoClientResult;
  /**
   * A client on a key that no workspace has stored yet, to ask the data
   * source about the key before it is saved. Its requests are recorded under
   * the workspace and actor of `context`, like those of any other client.
   */
  clientForKey(apiKey: string, context: RequestContext): VexqoClient;
  /**
   * The queue the requests of a workspace go through, or null when the
   * workspace has no key. Workspaces that use one key get the same queue, so
   * the scheduler can count what runs on a key against that key's limits.
   */
  queueFor(workspaceId: string): RequestQueue | null;
}

export interface VexqoProviderOptions {
  env: Pick<Env, 'APP_MODE' | 'APP_SECRET' | 'VEXQO_API_URL' | 'VEXQO_API_KEY'>;
  db: Database;
  /** A replacement for `fetch`. Tests pass the fake API here. */
  fetch?: typeof fetch;
  /**
   * The clock and the wait of every queue and client. Tests pass their own,
   * so a run that fills the minute of a queue does not wait a real minute.
   */
  time?: QueueTime;
  /**
   * What stands between a client and each of its requests, in this order. A
   * part of the server that limits spending adds its factory here.
   */
  guards?: SpendGuardFactory[];
}

/**
 * Makes one guard of several. Each holds in turn, and all settle with the
 * same charge. When one refuses, the request is not sent, so the holds taken
 * before it are given back in full.
 */
function composeGuards(guards: SpendGuard[]): SpendGuard | undefined {
  if (guards.length === 0) return undefined;
  return async (context, maxCredits) => {
    const holds: SpendHold[] = [];
    try {
      for (const guard of guards) holds.push(await guard(context, maxCredits));
    } catch (error) {
      for (const hold of holds) await hold.settle(0);
      throw error;
    }
    return {
      async settle(creditsUsed) {
        for (const hold of holds) await hold.settle(creditsUsed);
      },
    };
  };
}

/** Create one for the whole server and put it in `AppDeps`. */
export function createVexqoProvider(options: VexqoProviderOptions): VexqoProvider {
  const { env, db } = options;
  const queues = createQueueRegistry(options.time);

  /** A self-hosted workspace uses the key it stored. On the hosted version every workspace uses the server's. */
  function keyFor(workspaceId: string): string | null {
    if (env.APP_MODE === 'hosted') return env.VEXQO_API_KEY ?? null;
    const stored = db
      .select({ key: workspace.vexqoKeyEncrypted })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .get();
    return stored?.key ? decryptSecret(stored.key, env.APP_SECRET) : null;
  }

  function clientOn(apiKey: string, context: RequestContext): VexqoClient {
    const guards = (options.guards ?? []).flatMap((factory) => factory(context) ?? []);
    return createVexqoClient({
      apiUrl: env.VEXQO_API_URL,
      apiKey,
      queue: queues.forKey(apiKey),
      fetch: options.fetch,
      time: options.time,
      guard: composeGuards(guards),
      recordUsage: (entry) => recordUsage(db, entry),
    });
  }

  return {
    clientFor(context) {
      const apiKey = keyFor(context.workspaceId);
      if (apiKey === null) return { ok: false, reason: 'key_missing' };
      return { ok: true, client: clientOn(apiKey, context) };
    },
    clientForKey: clientOn,
    queueFor(workspaceId) {
      const apiKey = keyFor(workspaceId);
      return apiKey === null ? null : queues.forKey(apiKey);
    },
  };
}
