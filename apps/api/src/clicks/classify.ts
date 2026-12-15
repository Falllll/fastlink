import type { Device } from './click-sink.js';

// Obvious automated clients: crawlers, link unfurlers, HTTP libraries, headless browsers.
const BOT_PATTERN =
  /bot|crawl|spider|slurp|scrap|fetch|preview|facebookexternalhit|embedly|headless|lighthouse|curl\/|wget\/|python-|httpx|go-http-client|okhttp|java\/|axios\/|node-fetch|undici|postman|insomnia|k6\/|autocannon/i;
const MOBILE_PATTERN = /mobi|android|iphone|ipad|ipod|windows phone|blackberry|opera mini/i;
const DESKTOP_PATTERN = /windows nt|macintosh|mac os x|x11|linux|cros/i;

/**
 * Coarse device class from the User-Agent. A missing User-Agent counts as a bot: every real
 * browser sends one. Bots are stored (so totals stay honest) and excluded from charts by default.
 */
export function classifyDevice(userAgent: string | undefined): Device {
  if (!userAgent || !userAgent.trim()) return 'bot';
  if (BOT_PATTERN.test(userAgent)) return 'bot';
  if (MOBILE_PATTERN.test(userAgent)) return 'mobile';
  if (DESKTOP_PATTERN.test(userAgent)) return 'desktop';
  return 'other';
}

/** Host of an http(s) Referer header, lower-cased; null when absent or not a web URL. */
export function referrerHost(referer: string | undefined): string | null {
  if (!referer || referer.length > 2048) return null;
  try {
    const url = new URL(referer);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}
