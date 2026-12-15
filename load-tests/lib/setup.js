// Shared k6 setup helpers: register a throwaway user, create links, create an API key.
// createLinks needs LINK_CREATE_RATE_LIMIT_PER_MIN=0 on the api (one user creates far more than
// 30 links/min). Register and login are limited to 10/min per IP, so start no more than 10 runs a
// minute against one api process.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
const JSON_HEADERS = { 'content-type': 'application/json' };

/** Register a new user; returns its session cookie header value. */
export function registerUser() {
  const email = `k6-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const register = http.post(
    `${BASE_URL}/api/auth/register`,
    JSON.stringify({ email, password: 'load-test-password' }),
    { headers: JSON_HEADERS },
  );
  if (!check(register, { 'registered': (r) => r.status === 201 })) fail(`register failed: ${register.status}`);
  return `fl_session=${register.cookies.fl_session[0].value}`;
}

/** Create an API key for the user behind `cookie` (keys are created with the cookie only). */
export function createApiKey(cookie, name = 'k6') {
  const res = http.post(`${BASE_URL}/api/keys`, JSON.stringify({ name }), { headers: { ...JSON_HEADERS, cookie } });
  if (res.status !== 201) fail(`create API key failed: ${res.status} ${res.body}`);
  return res.json('data.key');
}

/**
 * Create `count` links with one new user, `parallel` requests at a time. Creating a link never
 * fills the redirect cache (it only evicts the code), so the new codes start cold.
 */
export function createLinks(count, parallel = 50) {
  const cookie = registerUser();
  const codes = [];
  for (let start = 0; start < count; start += parallel) {
    const batch = [];
    for (let i = start; i < Math.min(count, start + parallel); i++) {
      batch.push([
        'POST',
        `${BASE_URL}/api/links`,
        JSON.stringify({ targetUrl: `https://example.com/load-test/${i}` }),
        { headers: { ...JSON_HEADERS, cookie } },
      ]);
    }
    for (const res of http.batch(batch)) {
      if (res.status === 429) fail('create link hit the rate limit: start the api with LINK_CREATE_RATE_LIMIT_PER_MIN=0');
      if (res.status !== 201) fail(`create link failed: ${res.status} ${res.body}`);
      codes.push(res.json('data.code'));
    }
  }
  return { codes, cookie };
}
