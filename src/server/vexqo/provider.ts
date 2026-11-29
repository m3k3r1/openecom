// The one way the server gets a Vexqo client. A route, the scheduler and an
// agent tool all ask here, so they agree on which key a workspace uses, share
// that key's queue, and leave a usage row for every request.

import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { decryptSecret } from '../db/crypto';
import { workspace } from '../db/schema';
import type { Env } from '../env';
import type { ServerAccountWatch } from '../scheduler/credit-state';
import { recordUsage } from '../usage/ledger';
import { createVexqoClient, type VexqoClient } from './client';
import { KeyRefusedError, OutOfCreditsError, SourceFailureError } from './errors';
import { createQueueRegistry, type QueueTime, type RequestQueue, systemTime } from './queue';
import type { CreativeList, RequestContext, SpendGuard, SpendHold, VexqoAccount } from './types';

/**
 * Makes the spend guard of one client. It gets the context the client is
 * asked for, and returns nothing when it has no limit to keep for that
 * workspace and actor. A guard itself is described at `SpendGuard`.
 */
export type SpendGuardFactory = (context: RequestContext) => SpendGuard | undefined;

/**
 * A client, or the reason there is none.
 * - `key_missing`: the workspace has stored no key, or on the hosted version the server has none.
 * - `not_subscribed`: a hosted workspace with no active subscription, which may not use the server's key.
 */
export type VexqoClientResult =
  | { ok: true; client: VexqoClient }
  | { ok: false; reason: 'key_missing' | 'not_subscribed' };

/**
 * What a hosted server that sells subscriptions puts between a workspace and
 * the server's key. The key and its account are the operator's, so a
 * workspace is given a client only while it pays, sees its own balance where
 * a self-hosted one sees the account's, and is never handed a failure of the
 * operator's account as its own.
 */
export interface HostedKeyRules {
  /** Whether the workspace has an active subscription. Without one it gets no client and no queue. */
  subscribed(workspaceId: string): boolean;
  /**
   * What the workspace has left to spend, in whole credits. An account read
   * shows it in place of the balance of the server's account. Null when it
   * cannot be put in credits.
   */
  balanceCredits(workspaceId: string): number | null;
  /** Where a failure of the server's own account is noted, and a read of it that succeeded. */
  serverAccount: Pick<ServerAccountWatch, 'failed' | 'answered'>;
}

/**
 * The data source turned the server's own key down, or the server's account
 * is out of credits. A hosted workspace gets this in place of the error
 * about the key or the credits, because neither is the workspace's to fix:
 * to it, the data source could not answer.
 */
export class ProviderUnavailableError extends SourceFailureError {
  constructor(requestId: string | null) {
    super({ detail: 'The data provider is not available to this server right now.', requestId });
  }
}

export interface VexqoProvider {
  /**
   * The client for the workspace and actor of `context`. Pass the same
   * context to the calls made with it. Without a client, the result says why.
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
   * workspace gets no client. Workspaces that use one key get the same queue,
   * so the scheduler can count what runs on a key against that key's limits.
   */
  queueFor(workspaceId: string): RequestQueue | null;
  /**
   * Reads the account of the server's own key, for the hosted version to
   * learn whether that account pays again. The read belongs to no workspace,
   * so no guard holds for it and no usage row is written. It rejects when
   * the server has no key.
   */
  readServerAccount(): Promise<VexqoAccount>;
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
  /**
   * The rules of a hosted server that sells subscriptions. Leave it out on a
   * self-hosted install, and on a hosted server with no billing.
   */
  hosted?: HostedKeyRules;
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

/**
 * A client on the server's key, as a hosted workspace gets it. An account
 * read shows the workspace's own balance. A refusal of the key or of the
 * account's credits is noted for the operator and reaches the caller as a
 * `ProviderUnavailableError`.
 */
function onServerKey(client: VexqoClient, hosted: HostedKeyRules, time: QueueTime): VexqoClient {
  /**
   * The error to hand on in place of `error`. A refusal that the data source
   * answered with has a status. One with none was made by a guard before
   * anything was sent, and is the workspace's own.
   */
  function seenByWorkspace<Failure>(error: Failure): Failure | ProviderUnavailableError {
    const outOfCredits = error instanceof OutOfCreditsError;
    if (!(error instanceof KeyRefusedError || outOfCredits) || error.status === null) return error;
    hosted.serverAccount.failed(
      { kind: outOfCredits ? 'out_of_credits' : 'key_refused', creditsNeeded: outOfCredits ? error.needed : null },
      time.now(),
    );
    return new ProviderUnavailableError(error.requestId);
  }

  async function answered<Answer>(call: Promise<Answer>): Promise<Answer> {
    try {
      return await call;
    } catch (error) {
      throw seenByWorkspace(error);
    }
  }

  /** A list that ended early on a refusal carries the error with it and does not throw. */
  async function listed(call: Promise<CreativeList>): Promise<CreativeList> {
    const list = await answered(call);
    return list.pagingError ? { ...list, pagingError: seenByWorkspace(list.pagingError) } : list;
  }

  return {
    readPageCreatives: (input, context) => listed(client.readPageCreatives(input, context)),
    searchCreatives: (input, context) => listed(client.searchCreatives(input, context)),
    readCreative: (libraryId, context) => answered(client.readCreative(libraryId, context)),
    readProduct: (url, context) => answered(client.readProduct(url, context)),
    async readAccount(context) {
      const account = await answered(client.readAccount(context));
      hosted.serverAccount.answered(account);
      // The plan and the balance are the operator's. The limits and the price list hold for every workspace.
      return { ...account, plan: null, balance: hosted.balanceCredits(context.workspaceId) };
    },
  };
}

/** Create one for the whole server and put it in `AppDeps`. */
export function createVexqoProvider(options: VexqoProviderOptions): VexqoProvider {
  const { env, db } = options;
  const queues = createQueueRegistry(options.time);
  // The rules count only where every workspace is on the server's key.
  const hosted = env.APP_MODE === 'hosted' ? options.hosted : undefined;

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
      if (!hosted) return { ok: true, client: clientOn(apiKey, context) };
      if (!hosted.subscribed(context.workspaceId)) return { ok: false, reason: 'not_subscribed' };
      return { ok: true, client: onServerKey(clientOn(apiKey, context), hosted, options.time ?? systemTime) };
    },
    clientForKey: clientOn,
    queueFor(workspaceId) {
      const apiKey = keyFor(workspaceId);
      if (apiKey === null || (hosted && !hosted.subscribed(workspaceId))) return null;
      return queues.forKey(apiKey);
    },
    async readServerAccount() {
      const apiKey = env.VEXQO_API_KEY;
      if (!apiKey) throw new Error('The server has no API key of its own to read the account of');
      const client = createVexqoClient({
        apiUrl: env.VEXQO_API_URL,
        apiKey,
        queue: queues.forKey(apiKey),
        fetch: options.fetch,
        time: options.time,
      });
      // With no guard and no usage ledger on the client, the context is never read.
      return client.readAccount({ workspaceId: '', actor: { kind: 'schedule' } });
    },
  };
}
