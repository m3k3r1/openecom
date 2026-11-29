// Whether the account behind a workspace's requests can pay for them, as
// the app last learned it. A refused key or an empty balance fails every
// later request too, so the scheduler starts no run for a workspace in one of
// those states. What the app has stored stays readable all the while.
//
// The state is set by a scheduled run that failed for one of the two reasons,
// and it is lifted by a read of the account. That read costs nothing and
// answers at any balance. So its success proves the key, and only the balance
// in it says anything about the credits.
//
// On a hosted server that sells subscriptions there are two accounts. The
// one a workspace can run dry is its own balance, and that is the state kept
// on the workspace. The one at the data source is the server's, and its
// failure stops every workspace at once: `ServerAccountWatch` keeps that one.

import { eq, ne } from 'drizzle-orm';
import type { CreditState } from '../../shared/types';
import type { AppDeps } from '../app';
import { type Database, writeTransaction } from '../db/client';
import { workspace } from '../db/schema';
import { VexqoError } from '../vexqo/errors';
import type { RequestContext, VexqoAccount } from '../vexqo/types';

// How long a stopped workspace waits between two looks at its account.
const RECHECK_MS = 60 * 60 * 1000;

/** The credit state of a workspace, with the credits that `out_of_credits` waits for. */
export interface CreditStanding {
  creditState: CreditState;
  /** With `out_of_credits`: the credits the refused request needed. Null when the data source did not say. */
  creditsNeeded: number | null;
}

/** A failure that every later request of the account would meet as well. */
export interface AccountFailure {
  kind: 'key_refused' | 'out_of_credits';
  /** With `out_of_credits`: the most credits the refused request could cost, when the answer said. */
  creditsNeeded: number | null;
}

/**
 * What to do when the account fails for a workspace. Its scheduled runs stop,
 * and the workspace keeps the reason for the user to read.
 *
 * This is the one place that decides it. On a self-hosted install the
 * account is the workspace's own, on its own key. On a hosted server that
 * sells subscriptions it is the workspace's balance, and the only failure
 * that arrives here is `out_of_credits` for a balance that did not cover a
 * request: the provider hands a failure of the server's own key to the
 * `ServerAccountWatch` and never to a workspace.
 */
export function accountFailed(db: Database, workspaceId: string, failure: AccountFailure, now: number): void {
  db.update(workspace)
    .set({
      creditState: failure.kind,
      creditsNeeded: failure.kind === 'out_of_credits' ? failure.creditsNeeded : null,
      creditStateAt: now,
    })
    .where(eq(workspace.id, workspaceId))
    .run();
}

/**
 * Takes in a read of the account that succeeded, and returns where the
 * workspace stands after it. The answer itself ends `key_refused`. It ends
 * `out_of_credits` only when the balance covers what the refused request
 * needed, because the account answers at a balance of zero as well.
 */
export function accountAnswered(
  db: Database,
  workspaceId: string,
  account: Pick<VexqoAccount, 'balance'>,
  now: number,
): CreditStanding {
  return writeTransaction(db, (tx) => {
    const current = tx
      .select({ creditState: workspace.creditState, creditsNeeded: workspace.creditsNeeded })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .get();
    if (!current) throw new Error(`No workspace has the id ${workspaceId}`);

    // When the refused request did not say what it needed, one credit is the least it can have been.
    const covered = account.balance !== null && account.balance >= (current.creditsNeeded ?? 1);
    const lifted = current.creditState === 'key_refused' || (current.creditState === 'out_of_credits' && covered);
    const standing: CreditStanding = lifted ? { creditState: 'ok', creditsNeeded: null } : current;

    tx.update(workspace)
      .set({ accountReadAt: now, ...(lifted ? { ...standing, creditStateAt: now } : {}) })
      .where(eq(workspace.id, workspaceId))
      .run();
    return standing;
  });
}

/**
 * Looks at the account of every stopped workspace whose last look, or the
 * failure that stopped it, is an hour ago or longer. An account that answers
 * goes through `accountAnswered`. A workspace whose read fails stays stopped
 * until the next look.
 *
 * On a hosted server that sells subscriptions, the account of a workspace is
 * its balance in this database. Whatever adds to that balance ends the
 * stopped state on the spot, so no workspace is looked at here. The one
 * account to look at is the server's own, while it fails.
 */
export async function recheckStoppedAccounts(
  deps: Pick<AppDeps, 'db' | 'vexqo' | 'billing'>,
  now: number,
): Promise<void> {
  const { db, vexqo } = deps;
  const serverAccount = deps.billing?.serverAccount;

  // The look is noted before the account is asked. So two ticks that fire
  // together ask once, and an account that gives no answer is asked again in
  // an hour and not in a minute.
  const stoppedAndDue = (tx: Database): string[] => {
    const stopped = tx
      .select({ id: workspace.id, creditStateAt: workspace.creditStateAt, accountReadAt: workspace.accountReadAt })
      .from(workspace)
      .where(ne(workspace.creditState, 'ok'))
      .all()
      .filter((one) => Math.max(one.creditStateAt ?? 0, one.accountReadAt ?? 0) + RECHECK_MS <= now);
    for (const { id } of stopped) {
      tx.update(workspace).set({ accountReadAt: now }).where(eq(workspace.id, id)).run();
    }
    return stopped.map((one) => one.id);
  };
  const due = deps.billing ? [] : writeTransaction(db, stoppedAndDue);

  /** Reads an account. Null when the data source turned the read down or gave no answer in time. */
  async function answerOf(read: () => Promise<VexqoAccount>): Promise<VexqoAccount | null> {
    try {
      return await read();
    } catch (error) {
      // Nothing is known to have changed. Any other error is the tick's to report.
      if (error instanceof VexqoError) return null;
      throw error;
    }
  }

  await Promise.all([
    ...due.map(async (workspaceId) => {
      const context: RequestContext = { workspaceId, actor: { kind: 'schedule' } };
      const provided = vexqo.clientFor(context);
      if (!provided.ok) return;
      const account = await answerOf(() => provided.client.readAccount(context));
      if (account) accountAnswered(db, workspaceId, account, now);
    }),
    // The server's own account, when it is the one that failed.
    (async () => {
      if (!serverAccount?.lookDue(now)) return;
      const account = await answerOf(() => vexqo.readServerAccount());
      if (account) serverAccount.answered(account);
    })(),
  ]);
}

/** A failure of the server's own account, and when the data source first reported it. */
export interface ServerAccountFailure extends AccountFailure {
  since: number;
}

/**
 * Whether the server's own account at the data source can pay, on a hosted
 * server. Every workspace there uses the server's key, so one failure of that
 * key or its credits is one incident for all of them: the scheduler starts no
 * run while it lasts, and each workspace is shown that the data provider is
 * unavailable. No workspace is told that a key or credits of its own failed.
 *
 * It is kept in memory. A server that starts again starts with no incident,
 * and learns of one from the first request that the data source turns down.
 */
export interface ServerAccountWatch {
  /** The failure that is going on, or null while the account pays. */
  failure(): ServerAccountFailure | null;
  /**
   * Takes in a request that the data source turned down because of the
   * server's key or its credits. The first one opens an incident and tells
   * the operator. A later one, while the incident lasts, changes nothing.
   */
  failed(failure: AccountFailure, now: number): void;
  /**
   * Takes in a read of the server's account that succeeded. Like
   * `accountAnswered`, the answer itself ends a refused key, and it ends a
   * shortage of credits only when the balance covers what the refused
   * request needed.
   */
  answered(account: Pick<VexqoAccount, 'balance'>): void;
  /**
   * Whether it is time to look at the account: an incident is going on, and
   * the failure or the last look is an hour ago or longer. A call that
   * returns true counts as the look, so two ticks that fire together look once.
   */
  lookDue(now: number): boolean;
}

/**
 * Makes the watch of one server. `tellOperator` is called once for each
 * incident, when it opens.
 */
export function createServerAccountWatch(tellOperator: (failure: ServerAccountFailure) => void): ServerAccountWatch {
  let current: ServerAccountFailure | null = null;
  let lookedAt = 0;

  return {
    failure: () => current,
    failed(failure, now) {
      if (current) return;
      current = { ...failure, since: now };
      lookedAt = now;
      tellOperator(current);
    },
    answered(account) {
      if (!current) return;
      // When the refused request did not say what it needed, one credit is the least it can have been.
      const covered = account.balance !== null && account.balance >= (current.creditsNeeded ?? 1);
      if (current.kind === 'key_refused' || covered) current = null;
    },
    lookDue(now) {
      if (!current || lookedAt + RECHECK_MS > now) return false;
      lookedAt = now;
      return true;
    },
  };
}
