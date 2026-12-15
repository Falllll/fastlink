// Hot redirect path: 1 000 known codes requested at random, so after warm-up nearly every
// request is a repeat (cache) hit. Run the api twice to get the before/after rows. Both rate
// limits must be off: setup creates 1 000 links with one account (the creation limit is 30/min
// per user) and every request comes from one IP (the redirect limit is 300/min per IP):
//   REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 CACHE_ENABLED=false npm run start -w @fastlink/api   -> "no cache" baseline
//   REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 CACHE_ENABLED=true  npm run start -w @fastlink/api   -> LRU cache
// then: k6 run --summary-export load-tests/results/redirect-hot.json load-tests/redirect-hot.js
// (BASE_URL defaults to http://localhost:4000). Default load: 50 VUs as fast as they can for 30 s
// (VUS, DURATION). RATE=<req/s> switches to a fixed arrival rate instead (constant-arrival-rate),
// which is how the latency-at-fixed-load rows are measured.
import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, createLinks } from './lib/setup.js';

const LINKS = Number(__ENV.LINKS || 1000);
const RATE = Number(__ENV.RATE || 0);
const DURATION = __ENV.DURATION || '30s';

const hot = RATE
  ? {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Number(__ENV.VUS || 200),
      maxVUs: 1000,
    }
  : { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: DURATION };

export const options = {
  setupTimeout: '120s',
  scenarios: { hot },
  thresholds: {
    'http_req_duration{scenario:hot}': ['p(95)<20'],
    'http_req_failed{scenario:hot}': ['rate<0.001'],
    // Always true; makes k6 export this scenario's request count separately from setup's.
    'http_reqs{scenario:hot}': ['count>0'],
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const { codes } = createLinks(LINKS);
  // Warm the cache: request every code once, so the measured scenario is the hot path and does
  // not start with LINKS cold misses queued on the database (setup requests are not part of the
  // scenario's metrics).
  for (let i = 0; i < codes.length; i += 50) {
    http.batch(codes.slice(i, i + 50).map((code) => ['GET', `${BASE_URL}/${code}`, null, { redirects: 0 }]));
  }
  return { codes };
}

export default function (data) {
  const code = data.codes[Math.floor(Math.random() * data.codes.length)];
  const res = http.get(`${BASE_URL}/${code}`, { redirects: 0 });
  check(res, { 'status is 302': (r) => r.status === 302 });
}
