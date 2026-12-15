// Shared k6 setup: register a throwaway user and create `count` links through the public API.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';

export function createLinks(count) {
  const email = `k6-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const register = http.post(
    `${BASE_URL}/api/auth/register`,
    JSON.stringify({ email, password: 'load-test-password' }),
    { headers: { 'content-type': 'application/json' } },
  );
  if (!check(register, { 'registered': (r) => r.status === 201 })) fail(`register failed: ${register.status}`);
  const cookie = `fl_session=${register.cookies.fl_session[0].value}`;

  const codes = [];
  for (let i = 0; i < count; i++) {
    const res = http.post(
      `${BASE_URL}/api/links`,
      JSON.stringify({ targetUrl: `https://example.com/load-test/${i}` }),
      { headers: { 'content-type': 'application/json', cookie } },
    );
    if (res.status !== 201) fail(`create link ${i} failed: ${res.status} ${res.body}`);
    codes.push(res.json('data.code'));
  }
  return { codes, cookie };
}
