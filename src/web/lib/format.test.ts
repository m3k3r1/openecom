import { describe, expect, it } from 'vitest';
import {
  creativeFormatName,
  creditsInDollars,
  formatCompact,
  formatCreditCost,
  formatCredits,
  formatDollarRate,
  formatDollars,
  instagramProfileAddress,
  libraryAddress,
} from './format';

describe('an amount in millionths of a dollar, written in dollars', () => {
  it('is dollars and cents', () => {
    expect(formatDollars(10_000_000)).toBe('$10.00');
    expect(formatDollars(36_000_000)).toBe('$36.00');
    expect(formatDollars(1_234_560_000)).toBe('$1,234.56');
    expect(formatDollars(313_600)).toBe('$0.31');
    expect(formatDollars(0)).toBe('$0.00');
  });

  it('is "less than $0.01" for an amount above nothing and under a cent, which "$0.00" would call free', () => {
    expect(formatDollars(6_272)).toBe('less than $0.01');
    expect(formatDollars(1)).toBe('less than $0.01');
    expect(formatDollars(9_999)).toBe('less than $0.01');
    expect(formatDollars(10_000)).toBe('$0.01');
  });

  it('rounds to the nearest cent, and half a cent up', () => {
    expect(formatDollars(9_993_728)).toBe('$9.99');
    expect(formatDollars(9_996_000)).toBe('$10.00');
    expect(formatDollars(15_000)).toBe('$0.02');
    expect(formatDollars(14_999)).toBe('$0.01');
  });

  it('keeps the sign of an amount below nothing', () => {
    expect(formatDollars(-2_500_000)).toBe('-$2.50');
  });
});

describe('the price of one credit', () => {
  it('is written with every digit it has, and with two at least', () => {
    expect(formatDollarRate(3_136)).toBe('$0.003136');
    expect(formatDollarRate(10_000)).toBe('$0.01');
    expect(formatDollarRate(2_500_000)).toBe('$2.50');
    expect(formatDollarRate(1_000_000)).toBe('$1.00');
  });
});

describe('a number of credits with its dollar amount beside it', () => {
  it('is the credits and, in brackets, what they cost at the rate', () => {
    expect(formatCreditCost(360, 3_136)).toBe('360 credits ($1.13)');
    expect(formatCreditCost(3, 3_136)).toBe('3 credits (less than $0.01)');
    expect(formatCreditCost(1, 3_136)).toBe('1 credit (less than $0.01)');
  });

  it('is the credits alone where nobody is billed, which is where there is no rate', () => {
    expect(formatCreditCost(360, null)).toBe('360 credits');
    expect(formatCreditCost(360, null)).toBe(formatCredits(360));
  });
});

describe('what a number of credits costs at a rate', () => {
  it('is the credits times the rate, written in dollars', () => {
    // 2 credits at 3,136 millionths are 6,272 millionths, and fifty such requests are 313,600.
    expect(creditsInDollars(2, 3_136)).toBe('less than $0.01');
    expect(creditsInDollars(100, 3_136)).toBe('$0.31');
    expect(creditsInDollars(3_188, 3_136)).toBe('$10.00');
    expect(creditsInDollars(0, 3_136)).toBe('$0.00');
  });
});

describe('a large number in short form', () => {
  it('is written with a letter for thousands and millions, and with one decimal at most', () => {
    expect(formatCompact(3_480_000)).toBe('3.5M');
    expect(formatCompact(1_000_000)).toBe('1M');
    expect(formatCompact(18_400)).toBe('18.4K');
    expect(formatCompact(1_760_000_000)).toBe('1.8B');
  });

  it('is the number itself below a thousand', () => {
    expect(formatCompact(940)).toBe('940');
    expect(formatCompact(0)).toBe('0');
  });
});

describe('the format of an ad in plain words', () => {
  it('names the formats the library uses most', () => {
    expect(creativeFormatName('IMAGE')).toBe('Image');
    expect(creativeFormatName('VIDEO')).toBe('Video');
    expect(creativeFormatName('CAROUSEL')).toBe('Carousel');
    expect(creativeFormatName('DCO')).toBe('Dynamic');
    expect(creativeFormatName('DPA')).toBe('Catalog');
  });

  it("is the library's own name in sentence case for any other format", () => {
    expect(creativeFormatName('MULTI_IMAGES')).toBe('Multi images');
    expect(creativeFormatName('EVENT')).toBe('Event');
    expect(creativeFormatName('text')).toBe('Text');
  });
});

describe('the address of an ad in the Ad Library', () => {
  it('is built from the library id alone', () => {
    expect(libraryAddress('900800700603')).toBe('https://www.facebook.com/ads/library/?id=900800700603');
  });

  it('keeps an id that is no number inside the one parameter', () => {
    expect(libraryAddress('1&view_all_page_id=2#x')).toBe(
      'https://www.facebook.com/ads/library/?id=1%26view_all_page_id%3D2%23x',
    );
  });
});

describe('the address of an Instagram profile', () => {
  it('is built from a name of letters, digits, dots and underscores, 30 characters at most', () => {
    expect(instagramProfileAddress('north_peak.example')).toBe('https://www.instagram.com/north_peak.example/');
    expect(instagramProfileAddress('a'.repeat(30))).toBe(`https://www.instagram.com/${'a'.repeat(30)}/`);
  });

  it('is none for any other name, so nothing else a page wrote becomes a link', () => {
    for (const name of [
      '',
      'a'.repeat(31),
      'north-peak',
      'north peak',
      'north/peak',
      '../accounts/login',
      'north_peak?next=https://phish.example',
      'https://phish.example',
      'javascript:alert(1)',
      'north@peak',
    ]) {
      expect(instagramProfileAddress(name), name).toBeNull();
    }
  });
});
