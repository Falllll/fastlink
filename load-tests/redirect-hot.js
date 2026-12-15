// Hot redirect path: 1 000 known codes requested at random, so after warm-up nearly every
// request is a repeat (cache) hit. Run the api twice to get the before/after rows. Both rate
// limits must be off: setup creates 1 000 links with one account (the creation limit is 30/min
// per user) and every request comes from one IP (the redirect limit is 300/min per IP):
//   REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 CACHE_ENABLED=false npm run start -w @fastlink/api   -> "no cache" baseline
//   REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 CACHE_ENABLED=true  npm run start -w @fastlink/api   -> LRU cache
// then: k6 run load-tests/redirect-hot.js   (BASE_URL defaults to http://localhost:4000)
import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, createLinks } from './lib/setup.js';

const LINKS = Number(__ENV.LINKS || 1000);

export const options = {
  setupTimeout: '120s',
  scenarios: {
    hot: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS || 50),
      duration: __ENV.DURATION || '30s',
    },
  },
  thresholds: {
    'http_req_duration{scenario:hot}': ['p(95)<20'],
    'http_req_failed{scenario:hot}': ['rate<0.001'],
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  return createLinks(LINKS);
}

export default function (data) {
  const code = data.codes[Math.floor(Math.random() * data.codes.length)];
  const res = http.get(`${BASE_URL}/${code}`, { redirects: 0 });
  check(res, { 'status is 302': (r) => r.status === 302 });
}
