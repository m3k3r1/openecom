import { describe, expect, it } from 'vitest';
import { estimateCredits } from './estimate';

const DAILY = 24;

describe('estimateCredits', () => {
  it('estimates 36 credits a run and 1,080 a month for sixty live creatives and fifteen products', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 0,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
    });

    // 60 creatives at 10 a credit is 6, and 15 products at 2 each is 30.
    expect(estimate.perRun).toBe(36);
    // A daily refresh runs 30 times in 30 days.
    expect(estimate.perMonth).toBe(1080);
  });

  it('estimates a first load of 136 credits when a thousand stopped creatives are loaded too', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 1000,
      products: 15,
      loadStoppedCreatives: true,
      refreshIntervalHours: DAILY,
    });

    expect(estimate.firstLoad).toBe(136);
    // The stopped creatives are read once, so a later run costs what it did.
    expect(estimate.perRun).toBe(36);
  });

  it('leaves the stopped creatives out of the first load when that load is off', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 1000,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
    });

    expect(estimate.firstLoad).toBe(36);
  });

  it('rounds a part of ten creatives up to a whole credit', () => {
    const estimate = estimateCredits({
      liveCreatives: 61,
      stoppedCreatives: 0,
      products: 0,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
    });

    expect(estimate.perRun).toBe(7);
  });

  it('counts one credit for a read that finds no creative, as the price list does', () => {
    const estimate = estimateCredits({
      liveCreatives: 0,
      stoppedCreatives: 0,
      products: 0,
      loadStoppedCreatives: true,
      refreshIntervalHours: DAILY,
    });

    expect(estimate.perRun).toBe(1);
    expect(estimate.firstLoad).toBe(2);
  });

  it('multiplies the run by the runs in 30 days', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 0,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: 6,
    });

    // Every 6 hours is 120 runs in 30 days.
    expect(estimate.perMonth).toBe(36 * 120);
  });

  it('uses the price list of the account when it is given', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 0,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
      creditCosts: { facebook_ads_per_credit: 20, facebook_ad_details: 2, shopify_product: 5 },
    });

    // 60 creatives at 20 a credit is 3, and 15 products at 5 each is 75.
    expect(estimate.perRun).toBe(78);
    expect(estimate.pricesFrom).toBe('account');
  });

  it('uses the bundled price list when the account gave none', () => {
    const none = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 0,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
      creditCosts: null,
    });

    expect(none.perRun).toBe(36);
    expect(none.pricesFrom).toBe('bundled');
  });

  it('takes the bundled price for a price the account list lacks or gives as no usable number', () => {
    const estimate = estimateCredits({
      liveCreatives: 60,
      stoppedCreatives: 0,
      products: 15,
      loadStoppedCreatives: false,
      refreshIntervalHours: DAILY,
      creditCosts: { facebook_ads_per_credit: 0, shopify_product: 3 },
    });

    // The bundled 10 creatives a credit, and the account's 3 credits a product.
    expect(estimate.perRun).toBe(6 + 45);
  });
});
