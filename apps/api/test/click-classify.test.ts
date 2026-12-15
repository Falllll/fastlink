import { describe, expect, it } from 'vitest';
import { classifyDevice, referrerHost } from '../src/clicks/classify.js';
import { DailyIpHasher } from '../src/clicks/ip-hash.js';

describe('classifyDevice', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', 'desktop'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', 'desktop'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 'desktop'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', 'mobile'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 'mobile'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'bot'],
    ['facebookexternalhit/1.1', 'bot'],
    ['curl/8.9.1', 'bot'],
    ['python-requests/2.32', 'bot'],
    ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/140.0 Safari/537.36', 'bot'],
    ['SomeTV/1.0', 'other'],
    ['', 'bot'],
    [undefined, 'bot'],
  ])('%s -> %s', (ua, expected) => {
    expect(classifyDevice(ua)).toBe(expected);
  });
});

describe('referrerHost', () => {
  it('keeps only the lower-cased host of http(s) referrers', () => {
    expect(referrerHost('https://News.Ycombinator.com/item?id=1')).toBe('news.ycombinator.com');
    expect(referrerHost('http://localhost:3000/links')).toBe('localhost');
  });

  it('returns null for missing, invalid or non-web referrers', () => {
    expect(referrerHost(undefined)).toBeNull();
    expect(referrerHost('not a url')).toBeNull();
    expect(referrerHost('android-app://com.google.android.gm/')).toBeNull();
    expect(referrerHost(`https://example.com/${'a'.repeat(3000)}`)).toBeNull();
  });
});

describe('DailyIpHasher', () => {
  it('gives the same hash for the same IP on the same day, never the raw IP', () => {
    const hasher = new DailyIpHasher(() => new Date('2026-12-15T10:00:00Z'));
    const a = hasher.hash('203.0.113.7');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('203.0.113.7');
    expect(hasher.hash('203.0.113.7')).toBe(a);
    expect(hasher.hash('203.0.113.8')).not.toBe(a);
  });

  it('rotates the salt at the UTC day boundary', () => {
    let now = new Date('2026-12-15T23:59:59Z');
    const hasher = new DailyIpHasher(() => now);
    const before = hasher.hash('203.0.113.7');
    now = new Date('2026-12-16T00:00:00Z');
    expect(hasher.hash('203.0.113.7')).not.toBe(before);
  });

  it('returns null when the IP is unknown', () => {
    expect(new DailyIpHasher().hash(undefined)).toBeNull();
  });
});
