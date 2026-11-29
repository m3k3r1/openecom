import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv, parseEnv } from './env';

const secret = 'f3a9c1d27b6e4805a1c93d5e7f20b4c68d1e';

function exampleSecret(): string {
  const text = readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');
  const line = text.split('\n').find((entry) => entry.startsWith('APP_SECRET='));
  if (!line) throw new Error('.env.example has no APP_SECRET line');
  return line.slice('APP_SECRET='.length);
}

describe('parseEnv', () => {
  it('fails with no APP_SECRET and names the setting', () => {
    expect(() => parseEnv({})).toThrow(/APP_SECRET is required/);
  });

  it('refuses the example secret from .env.example', () => {
    const example = exampleSecret();

    // Long enough to pass the length rule, so the refusal is for being the example.
    expect(example.length).toBeGreaterThanOrEqual(32);
    expect(() => parseEnv({ APP_SECRET: example })).toThrow(/APP_SECRET is the example value/);
  });

  it('refuses a 10-character secret', () => {
    expect(() => parseEnv({ APP_SECRET: 'abcdefghij' })).toThrow(
      /APP_SECRET must be at least 32 characters/,
    );
  });

  it('fails in hosted mode with no APP_URL and names the setting', () => {
    expect(() => parseEnv({ APP_SECRET: secret, APP_MODE: 'hosted' })).toThrow(
      /APP_URL is required when APP_MODE is hosted/,
    );
  });

  it('accepts hosted mode with an APP_URL', () => {
    const env = parseEnv({
      APP_SECRET: secret,
      APP_MODE: 'hosted',
      APP_URL: 'https://tracker.example.com',
    });

    expect(env.APP_MODE).toBe('hosted');
    expect(env.APP_URL).toBe('https://tracker.example.com');
  });

  it('fills the defaults when only APP_SECRET is set', () => {
    expect(parseEnv({ APP_SECRET: secret })).toEqual({
      APP_MODE: 'selfhost',
      APP_SECRET: secret,
      APP_URL: 'http://localhost:3000',
      PORT: 3000,
      DATA_DIR: './data',
      TRUSTED_CLIENT_ADDRESS_HEADER: undefined,
      VEXQO_API_URL: 'https://api.vexqo.dev',
      VEXQO_API_KEY: undefined,
      MEDIA_MAX_BYTES: 26214400,
      MEDIA_MIN_FREE_BYTES: 1073741824,
      USAGE_RATE_MICROS_PER_CREDIT: 3136,
      mail: undefined,
      billing: undefined,
    });
  });

  it('builds the default APP_URL from PORT in selfhost mode', () => {
    expect(parseEnv({ APP_SECRET: secret, PORT: '8080' }).APP_URL).toBe('http://localhost:8080');
  });

  it('treats an empty value as not set', () => {
    const env = parseEnv({ APP_SECRET: secret, PORT: '', VEXQO_API_KEY: '', SMTP_HOST: '' });

    expect(env.PORT).toBe(3000);
    expect(env.VEXQO_API_KEY).toBeUndefined();
    expect(env.mail).toBeUndefined();
  });

  it('names every setting that fails its rule in one message', () => {
    expect(() => parseEnv({ PORT: 'eighty', APP_MODE: 'cloud' })).toThrow(
      /APP_MODE[^\n]*\n[^\n]*APP_SECRET[^\n]*\n[^\n]*PORT/,
    );
  });

  it('reads the mail settings as one group', () => {
    const env = parseEnv({
      APP_SECRET: secret,
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '587',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'mail-password',
      MAIL_FROM: 'Tracker <tracker@example.com>',
    });

    expect(env.mail).toEqual({
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: 587,
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'mail-password',
      MAIL_FROM: 'Tracker <tracker@example.com>',
    });
  });

  it('names the missing settings when the mail group is partly set', () => {
    const partly = { APP_SECRET: secret, SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' };

    expect(() => parseEnv(partly)).toThrow(/SMTP_USER is required when any mail setting is set/);
    expect(() => parseEnv(partly)).toThrow(/SMTP_PASSWORD is required/);
    expect(() => parseEnv(partly)).toThrow(/MAIL_FROM is required/);
  });

  it('reads the billing settings as one group and parses the tiers', () => {
    const env = parseEnv({
      APP_SECRET: secret,
      STRIPE_SECRET_KEY: 'sk_test_example',
      STRIPE_WEBHOOK_SECRET: 'whsec_example',
      BILLING_TIERS: '[{"id":"small","monthlyCents":1000}]',
      OPERATOR_EMAIL: 'ops@example.com',
      USAGE_RATE_MICROS_PER_CREDIT: '4000',
    });

    expect(env.billing).toEqual({
      STRIPE_SECRET_KEY: 'sk_test_example',
      STRIPE_WEBHOOK_SECRET: 'whsec_example',
      BILLING_TIERS: [{ id: 'small', monthlyCents: 1000 }],
      OPERATOR_EMAIL: 'ops@example.com',
    });
    expect(env.USAGE_RATE_MICROS_PER_CREDIT).toBe(4000);
  });

  it('names the missing settings when the billing group is partly set', () => {
    expect(() => parseEnv({ APP_SECRET: secret, STRIPE_SECRET_KEY: 'sk_test_example' })).toThrow(
      /STRIPE_WEBHOOK_SECRET is required when any billing setting is set/,
    );
  });

  it('refuses BILLING_TIERS that is not JSON', () => {
    expect(() =>
      parseEnv({
        APP_SECRET: secret,
        STRIPE_SECRET_KEY: 'sk_test_example',
        STRIPE_WEBHOOK_SECRET: 'whsec_example',
        BILLING_TIERS: '{small: 1000',
        OPERATOR_EMAIL: 'ops@example.com',
      }),
    ).toThrow(/BILLING_TIERS must be valid JSON/);
  });
});

describe('loadEnv', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints a message that names the setting and exits when a setting is wrong', () => {
    const printed: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((message: string) => {
      printed.push(message);
    });
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });

    expect(() => loadEnv({})).toThrow('exit 1');
    expect(printed.join('\n')).toMatch(/APP_SECRET is required/);
  });

  it('returns the settings when they are valid', () => {
    expect(loadEnv({ APP_SECRET: secret }).PORT).toBe(3000);
  });
});
