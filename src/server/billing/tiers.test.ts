// The subscription tiers and top-ups a hosted server offers, as the
// BILLING_TIERS setting gives them.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BillingPlanError, parseBillingPlan, topupMicros } from './tiers';

const tier = { id: 'starter', name: 'Starter', priceId: 'price_starter', monthlyPriceCents: 1000 };
const starter = { ...tier, includedUsageMicros: 10_000_000 };

/** The message of the error that parsing `raw` ends on. */
function problemOf(raw: unknown): string {
  try {
    parseBillingPlan(raw);
  } catch (error) {
    if (error instanceof BillingPlanError) return error.message;
    throw error;
  }
  throw new Error('The plan was accepted');
}

describe('the billing plan', () => {
  it('reads the tiers and the top-ups of the setting', () => {
    const plan = parseBillingPlan({ tiers: [starter], topups: [{ id: 'topup-10', amountCents: 1000 }] });

    expect(plan).toEqual({ tiers: [starter], topups: [{ id: 'topup-10', amountCents: 1000 }] });
  });

  it('takes a plan with no top-ups as one that sells none', () => {
    expect(parseBillingPlan({ tiers: [starter] }).topups).toEqual([]);
  });

  it('turns down a setting with no tier, since nobody could subscribe', () => {
    expect(problemOf({ tiers: [] })).toContain('tiers');
    expect(problemOf({})).toContain('tiers');
    expect(problemOf('starter')).toContain('BILLING_TIERS');
  });

  it('names the field that is missing or wrong', () => {
    expect(problemOf({ tiers: [tier] })).toContain('tiers.0.includedUsageMicros');
    expect(problemOf({ tiers: [{ ...starter, monthlyPriceCents: 9.99 }] })).toContain('tiers.0.monthlyPriceCents');
    expect(problemOf({ tiers: [{ ...starter, priceId: '' }] })).toContain('tiers.0.priceId');
    expect(problemOf({ tiers: [starter], topups: [{ id: 'small', amountCents: 0 }] })).toContain(
      'topups.0.amountCents',
    );
  });

  it('turns down two tiers that share an id or a price, because an invoice names its tier by the price', () => {
    const other = { ...starter, id: 'growth', priceId: 'price_growth' };

    expect(problemOf({ tiers: [starter, { ...other, id: 'starter' }] })).toContain('id "starter"');
    expect(problemOf({ tiers: [starter, { ...other, priceId: 'price_starter' }] })).toContain('"price_starter"');
    expect(
      problemOf({
        tiers: [starter],
        topups: [
          { id: 'topup', amountCents: 1000 },
          { id: 'topup', amountCents: 2500 },
        ],
      }),
    ).toContain('id "topup"');
  });

  it('counts a top-up of 10 dollars as 10 million millionths of a dollar', () => {
    expect(topupMicros(1000)).toBe(10_000_000);
  });
});

describe('the default plan in docs/hosted.md', () => {
  it('is a plan the server accepts, with the three tiers and the two top-ups', () => {
    // The document shows the setting as one JSON block. The block is read
    // from the file, so the plan an operator copies is one the server accepts.
    const document = readFileSync(new URL('../../../docs/hosted.md', import.meta.url), 'utf8');
    const block = /```json\n(\{\s*"tiers"[\s\S]*?)\n```/.exec(document)?.[1] ?? '';

    const plan = parseBillingPlan(JSON.parse(block));

    expect(plan.tiers.map((one) => [one.monthlyPriceCents, one.includedUsageMicros])).toEqual([
      [1000, 10_000_000],
      [3000, 36_000_000],
      [10000, 120_000_000],
    ]);
    expect(plan.topups.map((one) => one.amountCents)).toEqual([1000, 2500]);
  });
});
