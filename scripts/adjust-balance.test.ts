// The command that adjusts the balance of a hosted workspace from the host.
// It runs here against the database of a test server, the way the script
// runs against the database of the real one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScheduler, refreshTask } from '../src/server/scheduler/scheduler';
import { type HostedTest, hostedBilling, startHosted } from '../test/billing';
import { runAdjustment } from './adjust-balance';

const STARTER = 10_000_000;

let hosted: HostedTest;

beforeEach(async () => {
  hosted = await startHosted();
  await hosted.subscribe();
});

afterEach(() => {
  hosted.cleanup();
});

/** Runs the command with the settings of the test server, as a person on its host would. */
function run(...args: string[]) {
  const { APP_SECRET, DATA_DIR } = hosted.deps.env;
  return runAdjustment(args, { ...hostedBilling(), APP_SECRET, DATA_DIR });
}

function adjustments() {
  return hosted.ledger().filter((row) => row.kind === 'adjustment');
}

describe('scripts/adjust-balance.ts', () => {
  it('lowers the balance and writes a ledger row with its reference', () => {
    const result = run(hosted.user.workspaceId, '-2.50', 'refund-0042');

    expect(result.exitCode).toBe(0);
    expect(hosted.balance()).toBe(STARTER - 2_500_000);
    expect(adjustments()).toEqual([
      { kind: 'adjustment', amountMicros: -2_500_000, reference: 'adjustment:refund-0042' },
    ]);
    expect(result.output).toContain('7.50');
  });

  it('changes nothing when it is run a second time with the same reference', () => {
    run(hosted.user.workspaceId, '-2.50', 'refund-0042');

    const again = run(hosted.user.workspaceId, '-2.50', 'refund-0042');

    expect(again.exitCode).toBe(0);
    expect(again.output).toContain('refund-0042');
    expect(hosted.balance()).toBe(STARTER - 2_500_000);
    expect(adjustments()).toHaveLength(1);
  });

  it('adds a positive amount to the top-up balance, which a new period keeps', () => {
    const result = run(hosted.user.workspaceId, '5', 'goodwill-7');

    expect(result.exitCode).toBe(0);
    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER, topupMicros: 5_000_000 });
    expect(adjustments()).toEqual([{ kind: 'adjustment', amountMicros: 5_000_000, reference: 'adjustment:goodwill-7' }]);
  });

  it('takes a negative amount from the top-up balance first and from the allowance after it', async () => {
    await hosted.topUp(1000);

    run(hosted.user.workspaceId, '-12', 'refund-0043');

    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER - 2_000_000, topupMicros: 0 });
  });

  it('ends the stopped state when it adds what the refused request needed', async () => {
    // The whole balance is taken away, so the next scheduled run is refused and the workspace stops.
    run(hosted.user.workspaceId, '-10', 'chargeback-1');
    hosted.follow({ loadStoppedCreatives: false });
    await createScheduler([refreshTask(hosted.deps)]).tick(hosted.clock.now());
    expect((await hosted.workspaceState()).creditState).toBe('out_of_credits');

    const result = run(hosted.user.workspaceId, '+1.00', 'goodwill-8');

    expect(result.exitCode).toBe(0);
    expect(await hosted.workspaceState()).toMatchObject({ creditState: 'ok', billing: { stopReason: null } });
  });

  it('refuses an amount that would take the balance below zero, and says what the balance is', () => {
    const result = run(hosted.user.workspaceId, '-10.01', 'refund-0044');

    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('10.00');
    expect(hosted.balance()).toBe(STARTER);
    expect(adjustments()).toEqual([]);
  });

  it('refuses a workspace it does not know, an amount it cannot read and a call with a part missing', () => {
    const results = [
      run('no-such-workspace', '-1', 'refund-0045'),
      run(hosted.user.workspaceId, 'ten', 'refund-0046'),
      run(hosted.user.workspaceId, '0', 'refund-0047'),
      run(hosted.user.workspaceId, '-1.0000001', 'refund-0048'),
      run(hosted.user.workspaceId, '-1'),
      run(),
    ];

    expect(results.map((result) => result.exitCode)).toEqual([1, 1, 1, 1, 1, 1]);
    // The test did not start the script by its file, so the line names the command of a production install.
    expect(results.at(-1)?.output).toContain(
      'Usage: node dist/server/adjust-balance.js <workspace id> <signed amount in dollars> <reference>',
    );
    expect(hosted.balance()).toBe(STARTER);
    expect(adjustments()).toEqual([]);
  });
});
