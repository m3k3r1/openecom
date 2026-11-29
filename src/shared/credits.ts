// What a request to the data source costs, in credits. The server estimates
// and holds costs with it, and the web app shows them, so this file imports
// nothing from the server.

/** The prices the app's requests are charged by. */
export interface CreditPrices {
  /** How many creatives of a list read or a keyword search one credit buys. */
  creativesPerCredit: number;
  /** One creative read by its library id. */
  creativeLookup: number;
  /** One Shopify product read by its address. */
  shopifyProduct: number;
}

/**
 * The public price list, as it stood on 2026-11-29. An account can have other
 * prices. Its own list comes with the account read and goes before this one.
 */
export const BUNDLED_CREDIT_PRICES: CreditPrices = {
  creativesPerCredit: 10,
  creativeLookup: 2,
  shopifyProduct: 2,
};

// The names the data source gives these prices in the `credit_costs` of an
// account read.
const ACCOUNT_PRICE_NAMES: Record<keyof CreditPrices, string> = {
  creativesPerCredit: 'facebook_ads_per_credit',
  creativeLookup: 'facebook_ad_details',
  shopifyProduct: 'shopify_product',
};

function usablePrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * Reads the prices from the `credit_costs` of an account read. A price the
 * list lacks, or gives as anything but a whole number above zero, is taken
 * from the bundled list, so a partial list never yields a price of zero.
 */
export function creditPricesFrom(creditCosts: Record<string, unknown> | null | undefined): CreditPrices {
  const prices = { ...BUNDLED_CREDIT_PRICES };
  if (!creditCosts) return prices;
  for (const key of Object.keys(ACCOUNT_PRICE_NAMES) as (keyof CreditPrices)[]) {
    const value = creditCosts[ACCOUNT_PRICE_NAMES[key]];
    if (usablePrice(value)) prices[key] = value;
  }
  return prices;
}

/**
 * The credits one list request costs for `count` creatives: one credit for
 * every `creativesPerCredit`, rounded up. It is never less than one, because a
 * request that returns no creative is charged one credit all the same.
 */
export function listCredits(count: number, prices: CreditPrices = BUNDLED_CREDIT_PRICES): number {
  return Math.max(1, Math.ceil(count / prices.creativesPerCredit));
}
