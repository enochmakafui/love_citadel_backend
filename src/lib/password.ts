import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Node's built-in scrypt, so no native password-hashing package is needed.
// N=2^15 costs about 50 ms and 32 MB per hash: slow for anyone guessing,
// unnoticeable for one person signing in.
const SCRYPT_COST = 2 ** 15;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELISM = 1;
const SCRYPT_MAXIMUM_MEMORY = 64 * 1024 * 1024;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const HASH_PREFIX = 'scrypt';

export const MINIMUM_PASSWORD_LENGTH = 10;
export const MAXIMUM_PASSWORD_LENGTH = 128;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      KEY_LENGTH,
      {
        N: SCRYPT_COST,
        r: SCRYPT_BLOCK_SIZE,
        p: SCRYPT_PARALLELISM,
        maxmem: SCRYPT_MAXIMUM_MEMORY,
      },
      (error, key) => {
        if (error === null) {
          resolve(key);
        } else {
          reject(error);
        }
      },
    );
  });
}

/** 'scrypt$<salt>$<key>', both base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt);
  return [HASH_PREFIX, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [prefix, encodedSalt, encodedKey] = storedHash.split('$');
  if (prefix !== HASH_PREFIX || encodedSalt === undefined || encodedKey === undefined) {
    return false;
  }
  const expectedKey = Buffer.from(encodedKey, 'base64url');
  const actualKey = await deriveKey(password, Buffer.from(encodedSalt, 'base64url'));
  return expectedKey.length === actualKey.length && timingSafeEqual(expectedKey, actualKey);
}

// Checked against when the email has no account (or no password yet), so a
// wrong email takes as long as a wrong password and timing reveals nothing.
const UNUSED_SALT = randomBytes(SALT_BYTES);

export async function spendPasswordCheckTime(password: string): Promise<void> {
  await deriveKey(password, UNUSED_SALT);
}
