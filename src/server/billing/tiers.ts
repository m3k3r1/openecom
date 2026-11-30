// What a hosted server sells: the subscription tiers and the top-ups. Both
// come from the BILLING_TIERS setting, which is JSON in this shape:
//
//   {
//     "tiers": [
//       { "id": "starter", "name": "Starter", "priceId": "price_...",
//         "monthlyPriceCents": 1000, "includedUsageMicros": 10000000 }
//     ],
//     "topups": [{ "id": "topup-10", "amountCents": 1000 }]
//   }
//
// docs/hosted.md has the default set.

import { z } from 'zod';
import { MICROS_PER_CENT } from '../../shared/money';

/** One subscription tier. */
export interface BillingTier {
  /** The name of the tier in the app's own records and requests. Keep it once accounts have it. */
  id: string;
  /** The name the billing page shows. */
  name: string;
  /**
   * The id of the tier's recurring monthly price at the payment provider. A
   * paid invoice names its tier by this price.
   */
  priceId: string;
  /** What the provider charges a month, in cents. The billing page shows it, and the provider's price decides it. */
  monthlyPriceCents: number;
  /** The usage each paid month includes, in millionths of a dollar. */
  includedUsageMicros: number;
}

/** One top-up on offer. Its payment adds its amount to the top-up balance. */
export interface TopupOption {
  id: string;
  amountCents: number;
}

export interface BillingPlan {
  /** In the order the billing page shows them. */
  tiers: BillingTier[];
  topups: TopupOption[];
}

/** The BILLING_TIERS setting is not a plan. The message names each problem. */
export class BillingPlanError extends Error {
  constructor(problems: string[]) {
    super(`Invalid settings:\n${problems.map((problem) => `  BILLING_TIERS ${problem}.`).join('\n')}`);
    this.name = 'BillingPlanError';
  }
}

// Each message below continues a sentence that starts with the field's name.
const id = z
  .string({ error: 'must be text' })
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, { error: 'must be lower-case letters, digits, - or _' });
const wholeNumber = (min: number) =>
  z
    .number({ error: 'must be a whole number' })
    .int({ error: 'must be a whole number' })
    .min(min, { error: `must be at least ${min}` })
    .max(Number.MAX_SAFE_INTEGER, { error: 'is too large' });

const schema = z.object(
  {
    tiers: z
      .array(
        z.object({
          id,
          name: z.string({ error: 'must be text' }).trim().min(1, { error: 'must not be empty' }),
          priceId: z.string({ error: 'must be text' }).min(1, { error: 'must not be empty' }),
          monthlyPriceCents: wholeNumber(0),
          includedUsageMicros: wholeNumber(0),
        }),
        { error: 'must be a list of tiers' },
      )
      .min(1, { error: 'must have at least one tier' }),
    // The provider takes no card payment under half a dollar.
    topups: z.array(z.object({ id, amountCents: wholeNumber(50) }), { error: 'must be a list of top-ups' }).default([]),
  },
  { error: 'must be an object with `tiers` and `topups`' },
);

/** The values that more than one entry has. */
function repeated(values: string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

/**
 * Reads the parsed JSON of the BILLING_TIERS setting. Throws a
 * `BillingPlanError` that names every field that is missing or wrong.
 */
export function parseBillingPlan(raw: unknown): BillingPlan {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BillingPlanError(
      parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(' ')),
    );
  }
  const plan = parsed.data;

  const problems = [
    ...repeated(plan.tiers.map((tier) => tier.id)).map((value) => `has two tiers with the id "${value}"`),
    // An invoice names its tier by the price, so one price cannot stand for two tiers.
    ...repeated(plan.tiers.map((tier) => tier.priceId)).map((value) => `has two tiers with the price "${value}"`),
    ...repeated(plan.topups.map((topup) => topup.id)).map((value) => `has two top-ups with the id "${value}"`),
  ];
  if (problems.length > 0) throw new BillingPlanError(problems);
  return plan;
}

/** What a payment of this many cents adds to the top-up balance, in millionths of a dollar. */
export function topupMicros(amountCents: number): number {
  return amountCents * MICROS_PER_CENT;
}
