// Cold redirect path: every request asks for a DIFFERENT known code, so each one is a cache miss
// that reads the database (and then fills the cache). Measure only, no threshold; compare with
// redirect-hot.js. Restart the api right before the run so the cache starts empty:
//   REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 npm run start -w @fastlink/api
//   k6 run --summary-export load-tests/results/redirect-cold.json load-tests/redirect-cold.js
// Setup creates LINKS links first (creating a link does not cache it). The api logs
// "shutdown stats" at info level when stopped: linkResolver.loads should equal the request count.
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, createLinks } from './lib/setup.js';

// k6's request rate divides by the whole test time, which includes the long setup; this records
// the scenario's own wall time so req/s = http_reqs{scenario:cold} / cold_scenario_ms.
const coldScenarioMs = new Trend('cold_scenario_ms', true);

const LINKS = Number(__ENV.LINKS || 20000);

export const options = {
  setupTimeout: '300s',
  scenarios: {
    cold: {
      executor: 'shared-iterations',
      vus: Number(__ENV.VUS || 50),
      iterations: LINKS, // one request per code, each code exactly once
      maxDuration: '5m',
    },
  },
  thresholds: {
    // Measure only. This threshold just makes errors visible in the summary.
    'http_req_failed{scenario:cold}': ['rate<0.001'],
    // Always true; makes k6 export this scenario's request count separately from setup's.
    'http_reqs{scenario:cold}': ['count>0'],
    'http_req_duration{scenario:cold}': ['max>=0'], // exported for the summary only
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const { codes } = createLinks(LINKS);
  return { codes, startedAt: Date.now() };
}

export function teardown(data) {
  coldScenarioMs.add(Date.now() - data.startedAt);
}

export default function (data) {
  const code = data.codes[exec.scenario.iterationInTest];
  const res = http.get(`${BASE_URL}/${code}`, { redirects: 0, tags: { name: 'GET /:code (cold)' } });
  check(res, { 'status is 302': (r) => r.status === 302 });
}
