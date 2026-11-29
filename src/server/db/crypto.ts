// Encryption for the secrets the database stores, such as an API key or a
// webhook address. It protects them in a copied database file or a backup
// that comes without APP_SECRET. It does not protect them from someone who
// has both.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

// Every stored value starts with this tag. It names the format, so a later
// format can use another tag and values in this one stay readable.
const VERSION_TAG = 'v1:';

// The key is derived under this label, so it differs from every other key
// made from APP_SECRET, such as the one that signs sessions. Changing the
// label makes every stored secret unreadable.
const KEY_LABEL = 'stored-secrets';

const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

/** A stored secret could not be decrypted. */
export class SecretDecryptError extends Error {
  constructor() {
    // A wrong key and changed bytes fail the same check, so the message
    // names both causes.
    super(
      'A stored secret could not be decrypted. Either APP_SECRET has changed since the secret was saved, ' +
        'or the stored value is damaged. Set APP_SECRET back to its earlier value, or enter the secret again.',
    );
    this.name = 'SecretDecryptError';
  }
}

function deriveKey(appSecret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', appSecret, '', KEY_LABEL, 32));
}

/**
 * Encrypts a secret for storage. The result is the version tag followed by
 * the IV, the ciphertext and the authentication tag in base64url.
 */
export function encryptSecret(plaintext: string, appSecret: string): string {
  // A fresh IV for each value: AES-GCM breaks when one key uses an IV twice.
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(appSecret), iv);
  cipher.setAAD(Buffer.from(VERSION_TAG));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return VERSION_TAG + Buffer.concat([iv, ciphertext, cipher.getAuthTag()]).toString('base64url');
}

/**
 * Decrypts a value that `encryptSecret` made. Throws a `SecretDecryptError`
 * when `appSecret` is not the one it was encrypted with, or when the value
 * was changed after it was stored.
 */
export function decryptSecret(stored: string, appSecret: string): string {
  if (!stored.startsWith(VERSION_TAG)) throw new SecretDecryptError();
  const bytes = Buffer.from(stored.slice(VERSION_TAG.length), 'base64url');
  if (bytes.length < IV_BYTES + AUTH_TAG_BYTES) throw new SecretDecryptError();

  const iv = bytes.subarray(0, IV_BYTES);
  const ciphertext = bytes.subarray(IV_BYTES, bytes.length - AUTH_TAG_BYTES);
  const authTag = bytes.subarray(bytes.length - AUTH_TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', deriveKey(appSecret), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAAD(Buffer.from(VERSION_TAG));
  decipher.setAuthTag(authTag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretDecryptError();
  }
}

/**
 * What the API returns in place of a stored secret: a mask with the last four
 * characters, so a user can tell two secrets apart. A short secret shows no
 * character at all, because four would be most of it.
 */
export function maskSecret(secret: string): string {
  const mask = '••••';
  return secret.length >= 12 ? mask + secret.slice(-4) : mask;
}
