import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, maskSecret } from './crypto';

const appSecret = 'f3a9c1d27b6e4805a1c93d5e7f20b4c68d1e';
const otherAppSecret = '0b7d2e91c4a85f36d1e07a9c3b5f8e2d4c6a';

const VERSION_TAG = 'v1:';

/** Returns the stored value with the byte at `index` of its payload changed. */
function withAlteredByte(stored: string, index: number): string {
  const bytes = Buffer.from(stored.slice(VERSION_TAG.length), 'base64url');
  bytes[index] = bytes[index]! ^ 0x01;
  return VERSION_TAG + bytes.toString('base64url');
}

function payloadLength(stored: string): number {
  return Buffer.from(stored.slice(VERSION_TAG.length), 'base64url').length;
}

describe('encryptSecret and decryptSecret', () => {
  it('returns the same text after encrypting and decrypting', () => {
    for (const secret of ['vx_live_4f9a1c', 'https://hooks.slack.com/services/T0/B0/x9', 'clé sécrète ✓', '']) {
      expect(decryptSecret(encryptSecret(secret, appSecret), appSecret)).toBe(secret);
    }
  });

  it('starts every stored value with its version tag', () => {
    for (const secret of ['vx_live_4f9a1c', 'another value', '']) {
      expect(encryptSecret(secret, appSecret).startsWith(VERSION_TAG)).toBe(true);
    }
  });

  it('gives a different stored value each time the same text is encrypted', () => {
    expect(encryptSecret('vx_live_4f9a1c', appSecret)).not.toBe(encryptSecret('vx_live_4f9a1c', appSecret));
  });

  it('fails with a different APP_SECRET and says the secret changed', () => {
    const stored = encryptSecret('vx_live_4f9a1c', appSecret);

    expect(() => decryptSecret(stored, otherAppSecret)).toThrow(/APP_SECRET has changed/);
  });

  it('fails when any one byte of the stored value is altered', () => {
    const stored = encryptSecret('vx_live_4f9a1c', appSecret);
    const length = payloadLength(stored);

    expect(length).toBeGreaterThan(0);
    for (let index = 0; index < length; index++) {
      expect(() => decryptSecret(withAlteredByte(stored, index), appSecret)).toThrow(/stored value is damaged/);
    }
  });
});

describe('maskSecret', () => {
  it('shows the last four characters and nothing else of the secret', () => {
    const masked = maskSecret('vx_live_4f9a1c7e22b0');

    expect(masked.endsWith('22b0')).toBe(true);
    expect(masked).not.toContain('vx_live');
    expect(masked).not.toContain('7e22b0');
  });

  it('shows no character of a short secret', () => {
    const masked = maskSecret('abcd1234');

    for (const character of 'abcd1234') {
      expect(masked).not.toContain(character);
    }
  });
});
