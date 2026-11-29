// Agent tokens: what an AI agent sends to reach a workspace through the agent
// endpoint. A token reads what its workspace holds. It causes requests that
// cost credits only when the user allowed that, and then only up to the
// credits the user gave it for a day.
//
// The app keeps a hash of a token's secret and never the secret, so a copy of
// the database lets nobody in. Every function here takes the workspace id and
// filters by it, apart from the one that finds a token by its secret.
//
// The daily limit is kept in two places. `tokenSpendGuard` stands in front of
// every request a token causes, and the tool that adds a competitor asks
// `tokenBudget` before it commits to a first load. Both count the same day:
// midnight to midnight UTC, as the usage ledger does.

import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AgentTokenSummary } from '../../shared/types';
import type { Database } from '../db/client';
import { agentToken, competitor } from '../db/schema';
import { tokenCreditsToday } from '../usage/ledger';
import { VexqoError } from '../vexqo/errors';
import type { SpendGuardFactory } from '../vexqo/provider';
import { type QueueTime, systemTime } from '../vexqo/queue';
import type { Actor } from '../vexqo/types';

/** Every secret starts with this, so a person or a secret scanner can tell what a leaked one opens. */
export const TOKEN_PREFIX = 'oe_agent_';

type TokenRow = typeof agentToken.$inferSelect;

function hashOf(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function toSummary(row: TokenRow): AgentTokenSummary {
  return {
    id: row.id,
    name: row.name,
    maySpend: row.maySpend,
    dailyCreditLimit: row.dailyCreditLimit,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

export interface NewAgentToken {
  name: string;
  /**
   * The most credits the token's requests may cost in one day. A token with a
   * limit may spend, and a token with null is read-only: there is no token
   * that may spend without a limit.
   */
  dailyCreditLimit: number | null;
}

/**
 * Makes a token for a workspace, and returns it with its secret. The secret
 * is random and is returned by this call alone: only its hash is stored.
 */
export function createAgentToken(
  db: Database,
  workspaceId: string,
  input: NewAgentToken,
  now: number,
): { token: AgentTokenSummary; secret: string } {
  const secret = `${TOKEN_PREFIX}${randomBytes(32).toString('hex')}`;
  const row = db
    .insert(agentToken)
    .values({
      workspaceId,
      name: input.name,
      tokenHash: hashOf(secret),
      maySpend: input.dailyCreditLimit !== null,
      dailyCreditLimit: input.dailyCreditLimit,
      createdAt: now,
    })
    .returning()
    .get();
  return { token: toSummary(row), secret };
}

/** The tokens of a workspace that are not revoked, the newest first. */
export function listAgentTokens(db: Database, workspaceId: string): AgentTokenSummary[] {
  return db
    .select()
    .from(agentToken)
    .where(and(eq(agentToken.workspaceId, workspaceId), isNull(agentToken.revokedAt)))
    .orderBy(desc(agentToken.createdAt), desc(agentToken.id))
    .all()
    .map(toSummary);
}

/**
 * Revokes a token of a workspace, which ends its access at once. The row
 * stays, because the usage ledger names the token for what it spent. Returns
 * false when the workspace has no token with this id that is not revoked yet.
 */
export function revokeAgentToken(db: Database, workspaceId: string, id: string, now: number): boolean {
  const revoked = db
    .update(agentToken)
    .set({ revokedAt: now })
    .where(and(eq(agentToken.workspaceId, workspaceId), eq(agentToken.id, id), isNull(agentToken.revokedAt)))
    .returning({ id: agentToken.id })
    .get();
  return revoked !== undefined;
}

/** Who a request to the agent endpoint acts as: one token, and the one workspace it belongs to. */
export interface AgentIdentity {
  tokenId: string;
  workspaceId: string;
  maySpend: boolean;
  dailyCreditLimit: number | null;
}

/**
 * Finds the token a secret belongs to and notes that it was used at `now`.
 * Null for a secret that no token has, and for one of a revoked token.
 */
export function verifyAgentToken(db: Database, secret: string, now: number): AgentIdentity | null {
  const row = db
    .update(agentToken)
    .set({ lastUsedAt: now })
    .where(and(eq(agentToken.tokenHash, hashOf(secret)), isNull(agentToken.revokedAt)))
    .returning()
    .get();
  if (!row) return null;
  return {
    tokenId: row.id,
    workspaceId: row.workspaceId,
    maySpend: row.maySpend,
    dailyCreditLimit: row.dailyCreditLimit,
  };
}

/** Where a token that may spend stands against its daily limit. */
export interface TokenBudget {
  dailyCreditLimit: number;
  /** The credits its requests cost since midnight UTC, by the usage ledger. */
  usedToday: number;
  /**
   * The credits set aside for the first loads of the competitors it added
   * that are not done yet. A load that is done counts through the ledger.
   */
  reserved: number;
}

/** The daily limit of a token of a workspace. Null when it may not spend: it is revoked, read-only or unknown. */
function spendLimitOf(db: Database, workspaceId: string, tokenId: string): number | null {
  const row = db
    .select({ maySpend: agentToken.maySpend, dailyCreditLimit: agentToken.dailyCreditLimit })
    .from(agentToken)
    .where(and(eq(agentToken.workspaceId, workspaceId), eq(agentToken.id, tokenId), isNull(agentToken.revokedAt)))
    .get();
  return row?.maySpend ? row.dailyCreditLimit : null;
}

/**
 * Where a token stands against its daily limit at `now`. Null for a token
 * that may not spend. A caller that goes on to reserve credits has to read
 * this and write the reservation in one write transaction, so two callers
 * cannot both count on the same room.
 */
export function tokenBudget(db: Database, workspaceId: string, tokenId: string, now: number): TokenBudget | null {
  const dailyCreditLimit = spendLimitOf(db, workspaceId, tokenId);
  if (dailyCreditLimit === null) return null;
  const waiting = db
    .select({ credits: sql<number>`coalesce(sum(${competitor.firstLoadReservedCredits}), 0)` })
    .from(competitor)
    .where(
      and(
        eq(competitor.workspaceId, workspaceId),
        eq(competitor.addedByTokenId, tokenId),
        eq(competitor.firstLoadDone, false),
      ),
    )
    .get();
  return {
    dailyCreditLimit,
    usedToday: tokenCreditsToday(db, workspaceId, tokenId, now),
    reserved: waiting?.credits ?? 0,
  };
}

/**
 * Who the next run of a competitor is recorded under. It is the token that
 * added the competitor while the first load that token asked for is still to
 * be done, so the load counts against the token's daily limit. Every other
 * run is the schedule's: a refresh, the first load of a competitor a user
 * added, and a first load whose token was revoked in the meantime.
 */
export function runActorOf(db: Database, competitorId: string): Actor {
  const asked = db
    .select({ tokenId: agentToken.id })
    .from(competitor)
    .innerJoin(agentToken, eq(agentToken.id, competitor.addedByTokenId))
    .where(
      and(
        eq(competitor.id, competitorId),
        eq(competitor.firstLoadDone, false),
        isNotNull(competitor.firstLoadReservedCredits),
        isNull(agentToken.revokedAt),
      ),
    )
    .get();
  return asked ? { kind: 'token', tokenId: asked.tokenId } : { kind: 'schedule' };
}

/**
 * A request that a token caused was refused before it was sent, so it cost
 * nothing. A run that meets it ends the way it ends on a limit of the data
 * source, and is tried again at its next time.
 *
 * - `daily_limit`: the request could cost more than the token has left today.
 * - `not_allowed`: the token may not spend at all, because it was revoked or is read-only.
 */
export class TokenSpendError extends VexqoError {
  readonly reason: 'daily_limit' | 'not_allowed';
  /** With `daily_limit`: the limit, and the most the refused request could cost. */
  readonly dailyCreditLimit: number | null;
  /** With `daily_limit`: what the token used today, with the most its requests on their way can still cost. */
  readonly usedToday: number | null;
  readonly needed: number | null;

  constructor(refused: { dailyCreditLimit: number; usedToday: number; needed: number } | null) {
    super(
      refused
        ? 'The daily credit limit of the agent token does not cover this request'
        : 'This agent token may not spend credits',
      {
        detail: refused
          ? `The request can cost up to ${refused.needed} credits. With its requests that are on their way, ` +
            `the token has used ${refused.usedToday} of the ${refused.dailyCreditLimit} credits it may spend in a day.`
          : 'The token was revoked or is read-only.',
      },
      'rate_limited',
    );
    this.reason = refused ? 'daily_limit' : 'not_allowed';
    this.dailyCreditLimit = refused?.dailyCreditLimit ?? null;
    this.usedToday = refused?.usedToday ?? null;
    this.needed = refused?.needed ?? null;
  }
}

/**
 * The guard that keeps every request a token causes inside the token's daily
 * limit. Pass it to `createVexqoProvider` as one of its `guards`, once for
 * the server, with the clock the provider has.
 *
 * It refuses a request, with a `TokenSpendError`, when the credits the token
 * used today plus the most the request can cost would pass the limit. A
 * request that is on its way counts with the most it can cost until its
 * answer is in, so requests that run side by side cannot pass the limit
 * together. A request of a user or of the schedule is not its business.
 */
export function tokenSpendGuard({ db, time = systemTime }: { db: Database; time?: QueueTime }): SpendGuardFactory {
  // The most the requests of each token that are on their way can still cost.
  const onTheWay = new Map<string, number>();

  return ({ workspaceId, actor }) => {
    if (actor.kind !== 'token') return undefined;
    const { tokenId } = actor;

    return (_request, maxCredits) => {
      const dailyCreditLimit = spendLimitOf(db, workspaceId, tokenId);
      if (dailyCreditLimit === null) throw new TokenSpendError(null);

      const held = onTheWay.get(tokenId) ?? 0;
      const usedToday = tokenCreditsToday(db, workspaceId, tokenId, time.now()) + held;
      if (usedToday + maxCredits > dailyCreditLimit) {
        throw new TokenSpendError({ dailyCreditLimit, usedToday, needed: maxCredits });
      }

      onTheWay.set(tokenId, held + maxCredits);
      return {
        // The ledger gets the row of the answer right after this, so the
        // credits the request really cost count from there on.
        settle() {
          const left = (onTheWay.get(tokenId) ?? 0) - maxCredits;
          if (left > 0) onTheWay.set(tokenId, left);
          else onTheWay.delete(tokenId);
        },
      };
    };
  };
}
