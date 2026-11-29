// Adjusts the balance of a hosted workspace from the command line: a refund
// takes balance away, and a credit adds some. Run it in the folder the server
// runs in, with the server's settings in the environment or in .env. In a
// production install, which has the built file and no tsx:
//
//   node dist/server/adjust-balance.js <workspace id> <signed amount in dollars> <reference>
//
// In a checkout:
//
//   tsx scripts/adjust-balance.ts <workspace id> <signed amount in dollars> <reference>
//
// For example, to take 12.50 dollars back after refund re_123:
//
//   node dist/server/adjust-balance.js 3f6c... -12.50 refund-re_123
//
// It writes one row to the ledger under the reference. A second run with the
// same reference changes nothing, so a run that may have failed is safe to
// repeat. This command is the only way an adjustment is written: no route and
// no agent tool can post one.

import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { adjustBalance } from '../src/server/billing/allowance';
import { openDatabase } from '../src/server/db/client';
import { parseEnv } from '../src/server/env';
import { commandLine } from './command-line';

// The first line names the command the way this run was started.
const USAGE =
  `Usage: ${commandLine('adjust-balance')} <workspace id> <signed amount in dollars> <reference>\n` +
  'The amount is negative for a refund and positive for a credit, with up to six decimals: -12.50 or 5.\n' +
  'The reference names the reason, such as the id of the refund. One reference is applied once.';

export interface CommandResult {
  /** 0 when the adjustment is in the ledger, now or from an earlier run. 1 when nothing was written. */
  exitCode: number;
  /** What the command says, line by line. */
  output: string;
}

/**
 * Reads an amount of dollars into millionths of a dollar, with no rounding:
 * `-12.50` is -12,500,000. Null for a text that is no amount, for zero, and
 * for an amount with more than six decimals.
 */
function microsFrom(dollars: string): number | null {
  const parts = /^([+-]?)(\d{1,9})(?:\.(\d{1,6}))?$/.exec(dollars);
  if (!parts) return null;
  const [, sign, whole = '0', fraction = ''] = parts;
  const micros = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, '0'));
  return micros === 0 ? null : sign === '-' ? -micros : micros;
}

function dollars(micros: number): string {
  return `${(micros / 1_000_000).toFixed(2)} dollars`;
}

/**
 * Runs the command with its arguments and the settings in `source`, and
 * returns what it would print and its exit code. It opens the database in
 * the settings' data folder by itself, as the script does.
 */
export function runAdjustment(args: string[], source: Record<string, string | undefined>): CommandResult {
  const [workspaceId, amount, reference, ...rest] = args;
  if (!workspaceId || !amount || !reference || rest.length > 0) return { exitCode: 1, output: USAGE };
  const amountMicros = microsFrom(amount);
  if (amountMicros === null) {
    return { exitCode: 1, output: `"${amount}" is no amount to adjust by.\n${USAGE}` };
  }

  const env = parseEnv(source);
  const database = openDatabase(env.DATA_DIR);
  try {
    const result = adjustBalance(
      database.db,
      workspaceId,
      amountMicros,
      reference,
      env.USAGE_RATE_MICROS_PER_CREDIT,
      Date.now(),
    );
    switch (result.outcome) {
      case 'no_workspace':
        return { exitCode: 1, output: `No workspace has the id ${workspaceId}. Nothing was changed.` };
      case 'below_zero':
        return {
          exitCode: 1,
          output:
            `The workspace has ${dollars(result.balanceMicros)} left, which is less than the amount. ` +
            'Nothing was changed.',
        };
      case 'already_applied':
        return {
          exitCode: 0,
          output:
            `An adjustment with the reference ${reference} is in the ledger already. Nothing was changed. ` +
            `The allowance is ${dollars(result.allowanceMicros)} and the top-up balance ${dollars(result.topupMicros)}.`,
        };
      case 'applied':
        return {
          exitCode: 0,
          output:
            `Adjusted the balance of workspace ${workspaceId} by ${dollars(amountMicros)}, under the ` +
            `reference ${reference}. The allowance is now ${dollars(result.allowanceMicros)} and the top-up ` +
            `balance ${dollars(result.topupMicros)}.`,
        };
    }
  } finally {
    database.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // `pnpm dev` and `pnpm start` read .env from the folder they run in, and so
  // does this. A setting that is already in the environment wins.
  if (existsSync('.env')) process.loadEnvFile('.env');
  let result: CommandResult;
  try {
    result = runAdjustment(process.argv.slice(2), process.env);
  } catch (error) {
    // A setting that is missing or wrong. The message names it.
    result = { exitCode: 1, output: error instanceof Error ? error.message : String(error) };
  }
  (result.exitCode === 0 ? console.log : console.error)(result.output);
  process.exitCode = result.exitCode;
}
