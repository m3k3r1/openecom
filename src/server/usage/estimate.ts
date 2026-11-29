import { BUNDLED_CREDIT_PRICES, type CreditPrices, creditPricesFrom, listCredits } from '../../shared/credits';

const HOURS_IN_30_DAYS = 30 * 24;

export interface EstimateInput {
  /** The creatives the competitor's page runs now. */
  liveCreatives: number;
  /** The creatives of the page that have stopped. */
  stoppedCreatives: number;
  /** The distinct products that live creatives link to. */
  products: number;
  /** Whether the first load also reads the stopped creatives. */
  loadStoppedCreatives: boolean;
  refreshIntervalHours: number;
  /**
   * The `credit_costs` of the account read. Without it, as when the account
   * read failed, the bundled price list is used.
   */
  creditCosts?: Record<string, unknown> | null;
}

export interface CreditEstimate {
  /** The credits one refresh costs. */
  perRun: number;
  /** The credits the first load costs. */
  firstLoad: number;
  /** The credits the refreshes of 30 days cost, rounded to a whole credit. */
  perMonth: number;
  /** The prices the figures were worked out with. */
  prices: CreditPrices;
  pricesFrom: 'account' | 'bundled';
}

/**
 * Estimates what following one competitor costs. A refresh reads the live
 * creatives and then each product they link to. The first load costs the
 * same, plus one read of the stopped creatives when that load is on.
 *
 * The estimate leaves out the lookup that confirms a creative has stopped,
 * because nobody knows ahead how many will stop. The usage ledger has the
 * real spend.
 */
export function estimateCredits(input: EstimateInput): CreditEstimate {
  const prices = input.creditCosts ? creditPricesFrom(input.creditCosts) : BUNDLED_CREDIT_PRICES;

  const perRun = listCredits(input.liveCreatives, prices) + input.products * prices.shopifyProduct;
  const stoppedLoad = input.loadStoppedCreatives ? listCredits(input.stoppedCreatives, prices) : 0;

  return {
    perRun,
    firstLoad: perRun + stoppedLoad,
    perMonth: Math.round((perRun * HOURS_IN_30_DAYS) / input.refreshIntervalHours),
    prices,
    pricesFrom: input.creditCosts ? 'account' : 'bundled',
  };
}
