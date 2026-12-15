// Unknown codes: proves (or disproves) that the negative cache keeps them away from the database.
//   MODE=fixed  (default) a fixed set of UNKNOWN (1 000) unknown codes, requested at random: after
//                the first miss each code is cached as "missing" for 60 s, so the database sees
//                about one query per code per minute.
//   MODE=unique  every request a new random code: nothing to cache, every request reaches the DB.
// The api counts redirect lookups that reached the database and logs them at shutdown
// ("shutdown stats", linkResolver.loads, info level). Start the api with the redirect limit off
// (all requests come from one IP), stop it after the run and read that line:
//   REDIRECT_RATE_LIMIT_PER_MIN=0 npm run start -w @fastlink/api
//   k6 run -e MODE=fixed  --summary-export load-tests/results/redirect-unknown-fixed.json  load-tests/redirect-unknown.js
//   k6 run -e MODE=unique --summary-export load-tests/results/redirect-unknown-unique.json load-tests/redirect-unknown.js
import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL } from './lib/setup.js';

const MODE = __ENV.MODE || 'fixed';
const UNKNOWN = Number(__ENV.UNKNOWN || 1000);
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

if (MODE !== 'fixed' && MODE !== 'unique') throw new Error(`MODE must be fixed or unique, got ${MODE}`);

// 404 is the expected answer here, not a failure.
http.setResponseCallback(http.expectedStatuses(404));

export const options = {
  scenarios: {
    unknown: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 50),
      duration: __ENV.DURATION || '30s',
    },
  },
  thresholds: {
    'http_req_failed{scenario:unknown}': ['rate<0.001'],
    // Always true; makes k6 export this scenario's request count separately from setup's.
    'http_reqs{scenario:unknown}': ['count>0'],
    'http_req_duration{scenario:unknown}': ['max>=0'], // exported for the summary only
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

function randomCode(length) {
  let s = '';
  for (let i = 0; i < length; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

export function setup() {
  // 11 characters: generated codes have 7, so these can never collide with a real link.
  const codes = [];
  for (let i = 0; i < UNKNOWN; i++) codes.push(`zz${randomCode(9)}`);
  return { codes };
}

export default function (data) {
  const code = MODE === 'fixed' ? data.codes[Math.floor(Math.random() * data.codes.length)] : `zu${randomCode(14)}`;
  const res = http.get(`${BASE_URL}/${code}`, { redirects: 0, tags: { name: `GET /:code (unknown, ${MODE})` } });
  check(res, { 'status is 404': (r) => r.status === 404 });
}
