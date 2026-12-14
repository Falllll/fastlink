// Web Crypto: available in Node >= 19 and browsers, so this module is safe to import anywhere.
const randomBytes = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Random base62 string from a CSPRNG. Uses rejection sampling (bytes >= 248 are discarded)
 * so every character is equally likely.
 */
export function randomBase62(length: number): string {
  if (!Number.isInteger(length) || length < 1) throw new RangeError('length must be a positive integer');
  let out = '';
  while (out.length < length) {
    const bytes = randomBytes(length * 2);
    for (const b of bytes) {
      if (b < 248) out += BASE62_ALPHABET[b % 62];
      if (out.length === length) break;
    }
  }
  return out;
}
