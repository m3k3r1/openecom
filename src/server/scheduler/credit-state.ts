// Whether the account behind a workspace's requests can pay for them, as
// the app last learned it. A refused key or an empty balance fails every
// later request too, so the scheduler starts no run for a workspace in one of
// those states. What the app has stored stays readable all the while.
//
// The state is set by a scheduled run that failed for one of the two reasons,
// and it is lifted by a read of the account. That read costs nothing and
// answers at any balance. So its success proves the key, and only the balance
// in it says anything about the credits.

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
 * This is the one place that decides it. Today the account is the
 * workspace's own, on its own key. On the hosted version the key is the
 * server's, and a failure of that key is not one workspace's to fix, so that
 * version changes what happens here.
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
 */
export async function recheckStoppedAccounts(deps: Pick<AppDeps, 'db' | 'vexqo'>, now: number): Promise<void> {
  const { db, vexqo } = deps;

  // The look is noted before the account is asked. So two ticks that fire
  // together ask once, and an account that gives no answer is asked again in
  // an hour and not in a minute.
  const due = writeTransaction(db, (tx) => {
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
  });

  await Promise.all(
    due.map(async (workspaceId) => {
      const context: RequestContext = { workspaceId, actor: { kind: 'schedule' } };
      const provided = vexqo.clientFor(context);
      if (!provided.ok) return;
      let account: VexqoAccount;
      try {
        account = await provided.client.readAccount(context);
      } catch (error) {
        // The data source turned the read down or gave no answer in time, so
        // nothing is known to have changed. Any other error is the tick's to report.
        if (error instanceof VexqoError) return;
        throw error;
      }
      accountAnswered(db, workspaceId, account, now);
    }),
  );
}
