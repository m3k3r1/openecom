import { describe, expect, it } from 'vitest';
import { dailyLimitOf } from './agent-tokens';

describe('the daily credit limit a new token is given', () => {
  it('takes a whole number of credits from 1 to 1,000,000', () => {
    expect(dailyLimitOf('1')).toBe(1);
    expect(dailyLimitOf('50')).toBe(50);
    expect(dailyLimitOf(' 150 ')).toBe(150);
    expect(dailyLimitOf('1000000')).toBe(1_000_000);
  });

  it('takes nothing else, so a spending token is never made without a limit', () => {
    for (const text of ['', '   ', '0', '-5', '1000001', '1.5', '1e3', '50 credits', 'ten']) {
      expect(dailyLimitOf(text), `"${text}"`).toBeNull();
    }
  });
});
