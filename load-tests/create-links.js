// Authenticated link creation through the REST API with a Bearer API key.
//   SCENARIO=create (default): VUS clients create links as fast as they can for DURATION.
//     Threshold p95 < 100 ms. Start the api with the creation limit off:
//       LINK_CREATE_RATE_LIMIT_PER_MIN=0 npm run start -w @fastlink/api
//       k6 run --summary-export load-tests/results/create-links.json load-tests/create-links.js
//   SCENARIO=limit: the api runs with its creation limit ON (default 30/min per user). One client
//     sends ATTEMPTS creates back to back; the first LIMIT must be 201, every later one 429 with
//     Retry-After. Set LIMIT to the api's LINK_CREATE_RATE_LIMIT_PER_MIN.
//       npm run start -w @fastlink/api
//       k6 run -e SCENARIO=limit --summary-export load-tests/results/create-links-limit.json load-tests/create-links.js
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { BASE_URL, createApiKey, registerUser } from './lib/setup.js';

const SCENARIO = __ENV.SCENARIO || 'create';
const LIMIT = Number(__ENV.LIMIT || 30);
const ATTEMPTS = Number(__ENV.ATTEMPTS || LIMIT + 10);

if (SCENARIO !== 'create' && SCENARIO !== 'limit') throw new Error(`SCENARIO must be create or limit, got ${SCENARIO}`);

const scenarios = {
  create: {
    create: { executor: 'constant-vus', vus: Number(__ENV.VUS || 20), duration: __ENV.DURATION || '30s' },
  },
  // One VU, strictly sequential, so the order of 201s and 429s is deterministic.
  limit: {
    limit: { executor: 'shared-iterations', vus: 1, iterations: ATTEMPTS, maxDuration: '50s' },
  },
};

const thresholds = {
  create: {
    'http_req_duration{scenario:create}': ['p(95)<100'],
    'http_req_failed{scenario:create}': ['rate<0.001'],
    'http_reqs{scenario:create}': ['count>0'], // exported separately from setup's requests
  },
  limit: {
    // Every check must pass: 201 up to the limit, then 429 with Retry-After.
    'checks{scenario:limit}': ['rate==1'],
    'http_req_duration{scenario:limit}': ['max>=0'], // exported for the summary only
    'http_reqs{scenario:limit}': ['count>0'],
  },
};

if (SCENARIO === 'limit') http.setResponseCallback(http.expectedStatuses(201, 429));

export const options = {
  setupTimeout: '60s',
  scenarios: scenarios[SCENARIO],
  thresholds: thresholds[SCENARIO],
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const cookie = registerUser();
  return { key: createApiKey(cookie, `k6 ${SCENARIO}`) };
}

export default function (data) {
  const res = http.post(
    `${BASE_URL}/api/links`,
    JSON.stringify({ targetUrl: `https://example.com/k6/${exec.vu.idInTest}/${exec.scenario.iterationInTest}` }),
    { headers: { 'content-type': 'application/json', authorization: `Bearer ${data.key}` }, tags: { name: 'POST /api/links' } },
  );
  if (SCENARIO === 'create') {
    check(res, { 'status is 201': (r) => r.status === 201 });
    return;
  }
  const n = exec.scenario.iterationInTest; // 0-based
  if (n < LIMIT) {
    check(res, { 'within the limit: 201': (r) => r.status === 201 });
  } else {
    check(res, {
      'over the limit: 429': (r) => r.status === 429,
      'over the limit: Retry-After set': (r) => Number(r.headers['Retry-After']) > 0,
      'over the limit: RATE_LIMITED body': (r) => r.status === 429 && r.json('error.code') === 'RATE_LIMITED',
    });
  }
}
