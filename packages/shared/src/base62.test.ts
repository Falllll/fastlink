import { describe, expect, it } from 'vitest';
import { BASE62_ALPHABET, randomBase62 } from './base62.js';

describe('randomBase62', () => {
  it('returns a string of the requested length from the base62 alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const s = randomBase62(7);
      expect(s).toMatch(/^[0-9A-Za-z]{7}$/);
    }
  });

  it('uses every character of the alphabet (rough uniformity check)', () => {
    const seen = new Set(randomBase62(20_000));
    expect(seen.size).toBe(BASE62_ALPHABET.length);
  });

  it('rejects invalid lengths', () => {
    expect(() => randomBase62(0)).toThrow(RangeError);
    expect(() => randomBase62(1.5)).toThrow(RangeError);
  });
});
