# FastLink

A URL shortener built to answer one question: **can redirects stay fast under load while every click is still counted?**

FastLink is a Node.js + TypeScript monorepo: a Fastify API that serves the redirects and a REST API, and a Next.js dashboard with per-link click stats. It runs with one command and no external services: the database is PGlite (Postgres compiled to WebAssembly), and the cache, click queue and rate limits live in the API process behind interfaces, so Redis or a real Postgres can be plugged in later.

| Your links | Click stats per link |
|---|---|
| ![Links](assets/screenshot-links.png) | ![Stats](assets/screenshot-stats.png) |

The links and clicks in these screenshots are local test data.

All numbers below come from k6 runs on my own laptop. Nothing here is estimated.

## Results

| What changed | Before | After |
|---|---|---|
| LRU cache on the redirect path | 1 380 req/s, p50 34.2 ms | **7 840 req/s, p50 6.1 ms** |
| Clicks queued and written in batches, instead of one DB write per redirect | 347 req/s, p50 141.3 ms | **7 840 req/s, p50 6.1 ms (22×)** |
| PGlite moved off the API's event loop into a worker thread (p99 at a fixed 2 000 req/s) | 28.2 ms | **1.1 ms** |
| Negative cache: 175 781 requests for 1 000 unknown codes | — | **1 000 database lookups** |

<details>
<summary>Full results table</summary>

Machine: AMD Ryzen 7 7435HS (8 cores / 16 threads), 16 GB RAM, Windows 11, laptop on AC power, bare metal (no Docker). Node v22.15.0, k6 v2.4.0. k6 and the API ran on the same machine.

Setup: built API (`node dist/server.js`), `NODE_ENV=production`, `LOG_LEVEL=warn`, a fresh PGlite data directory per run, stats jobs off, rate limits off unless the row is about the limiter. Saturated rows: 50 virtual users for 30 s, 1 000 links, cache warmed in setup. Each row is the median of 3 runs. k6 on Windows resolves about 0.5 ms, so smaller values are shown as "< 0.5 ms".

| Scenario | PGlite | req/s | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|
| redirect-hot, no cache | worker | 1 380 | 34.2 ms | 56.5 ms | 66.1 ms | 0% |
| redirect-hot, LRU cache | worker | 7 840 | 6.1 ms | 8.4 ms | 10.4 ms | 0% |
| redirect-hot, no cache | inline | 1 172 | 39.9 ms | 62.6 ms | 80.7 ms | 0% |
| redirect-hot, LRU cache | inline | 5 340 | 6.8 ms | 30.1 ms | 39.0 ms | 0% |
| redirect-hot, DB write per click (`CLICK_SINK=sync`) | worker | 347 | 141.3 ms | 168.7 ms | 186.3 ms | 0% |
| redirect-hot, DB write per click | inline | 462 | 107.7 ms | 126.4 ms | 134.9 ms | 0% |
| redirect-hot, fixed 2 000 req/s | inline | 2 000 | < 0.5 ms | 18.7 ms | 28.2 ms | 0% |
| redirect-hot, fixed 2 000 req/s | worker | 2 000 | < 0.5 ms | 0.5 ms | 1.1 ms | 0% |
| redirect-hot, fixed 5 000 req/s | inline | 4 945 * | 40.9 ms | 123.4 ms | 137.7 ms | 0% |
| redirect-hot, fixed 5 000 req/s | worker | 4 988 * | < 0.5 ms | 4.9 ms | 56.7 ms | 0% |
| redirect-hot, rate limiter on (never triggers) | worker | 7 266 | 6.6 ms | 9.0 ms | 10.9 ms | 0% |
| redirect-cold: 20 000 codes, each once, empty cache | worker | 1 234 | 34.8 ms | 85.8 ms | 99.1 ms | 0% |
| redirect-unknown: 1 000 unknown codes, repeated | worker | 6 896 | 6.8 ms | 9.1 ms | 11.2 ms | 0% |
| redirect-unknown: a new random code every request | worker | 1 446 | 33.5 ms | 42.6 ms | 59.6 ms | 0% |
| create-links with an API key, 20 VUs (threshold p95 < 100 ms: passed) | worker | 515 | 37.4 ms | 49.3 ms | 60.0 ms | 0% |

\* k6 could not send every request at 5 000 req/s (1 667 skipped inline, 350 skipped in worker mode), because k6 and the API share the same CPU.

With the creation limit on (30 per minute), the first 30 requests got 201 and the next 10 got 429 with `Retry-After`.

The raw k6 summaries are in [`load-tests/results/`](load-tests/results/).

</details>

## How it works

![FastLink architecture](assets/architecture.svg)

### 1. The redirect path

`GET /:code` is the hot path. It never writes to the database.

1. **LRU cache.** The code is looked up in an in-memory LRU cache (100 000 entries, 24 h TTL). A cache hit answers straight away.
2. **Negative cache.** Codes that don't exist are cached too, as "missing", for 60 s. A flood of requests for the same unknown code costs one database query, not thousands.
3. **Single-flight.** If 50 requests miss the cache for the same code at the same moment, only one database query runs, and the other 49 wait for its result.
4. **Expiry.** Every hit, including cache hits, checks `expires_at`. Expired links return `410 Gone` and are evicted.
5. **302, not 301.** Browsers cache a 301 forever, so later clicks would never reach the server and would never be counted.
6. **Cache invalidation.** Updating or deleting a link evicts its code after the database commit, never before, so a request in between can't re-cache the old target.

### 2. The click pipeline

The redirect only pushes the click into an in-process queue and returns.

- The **batcher** flushes every 500 clicks or every second, whichever comes first, as **one transaction**: one `INSERT` for all the clicks and one `UPDATE` for the per-link counters. The columns are passed as Postgres arrays through `unnest`, so a 500-row batch needs 5 parameters instead of 2 500. On PGlite that measured 21 → 12 ms per batch.
- If the database is down or the queue is full, the click is dropped and logged. **The redirect still works**: a broken analytics pipeline never turns into a 500 for the visitor.
- Each click records the device class (mobile, desktop, bot, other, from the User-Agent), the referrer host, and a **hashed IP**: `sha256(daily salt + IP)`. The salt is random, rotates every UTC day and is never stored, so unique visitors can be counted per day but a hash can't be reversed or linked across days.

### 3. Daily stats

- A background job **rolls raw clicks up into one row per link per day** (clicks, unique visitors, devices, top referrers) and deletes raw clicks older than 30 days.
- It runs on start and every 10 minutes, and **catches up on any days it missed**, so a server that was off at midnight doesn't lose a day. A watermark in the database records the last finished day.
- It works through links in **small chunks** (25 links per transaction) and yields to the event loop between chunks. The first version used a correlated subquery that rescanned every row once per link. `EXPLAIN ANALYZE` showed the cost was quadratic, and one chunk stalled redirects for 1.8 s. After rewriting the query, the worst stall is **33 ms** for 200 000 clicks.
- The stats endpoint reads finished days from the rollup table and computes days that aren't rolled up yet (like today) live from raw clicks, using **the same SQL definition** for both, so the two can't drift apart.
- Bots are counted, but hidden from the chart by default.

### 4. PGlite in a worker thread

PGlite is Postgres compiled to WebAssembly. At first it ran on the API's own event loop, so every batch flush froze the redirects for ~12 ms. The median didn't change, but p99 at 2 000 req/s rose to 28 ms.

The fix: PGlite now runs in a **`worker_thread`** and serves the Postgres wire protocol on `127.0.0.1` through [`@electric-sql/pglite-socket`](https://pglite.dev/docs/pglite-socket). The API talks to it with the normal `postgres` driver, the same code path as a real Postgres server. Database work no longer blocks the redirects: **p99 at 2 000 req/s went from 28.2 ms to 1.1 ms**, and saturated throughput from 5 340 to 7 840 req/s.

`PGLITE_MODE=inline` switches back to the old setup for comparison.

### 5. API keys and rate limits

- API keys look like `fl_…` (256 bits of randomness). Only a SHA-256 hash is stored, the full key is shown **once**, and revoking works on the next request (no key cache).
- A request with an `Authorization` header must carry a valid key, otherwise it gets a 401, even if it also has a valid session cookie. There's no silent fallback.
- Rate limits: redirects 300/min per IP (404s count too, which stops random-code floods), link creation 30/min per user (cookie and API key share one budget), login and register 10/min per IP, key creation 10/min per user. Each limit is configurable, and `0` turns it off for load tests.

## Features

- Short links with a random 7-character code or a custom alias, and an optional expiry date
- Dashboard: sign up, create and list links, a 7/30-day click chart per link, device breakdown, top referrers, API key management (editing and deleting links is API-only for now)
- REST API with session cookie or Bearer API key auth
- Click stats with bot filtering and privacy-preserving unique visitors
- k6 load-test suite, Vitest unit and route tests, Playwright end-to-end test with accessibility checks (axe)

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 22, TypeScript (strict) |
| API | Fastify 5, Zod 4 validation |
| Database | PGlite via Drizzle ORM and drizzle-kit migrations; any Postgres via `DATABASE_URL` |
| Cache | `lru-cache`, behind a `LinkCache` interface |
| Click queue | In-process batcher, behind a `ClickSink` interface |
| Auth | Argon2id passwords (`@node-rs/argon2`), httpOnly session cookies, hashed API keys |
| Dashboard | Next.js 16 (App Router), Tailwind CSS 4, hand-written SVG charts |
| Tests | Vitest, Fastify `inject`, Playwright + axe, k6 |
| CI | GitHub Actions: typecheck, lint, test, build |

## Getting started

Requirements: Node.js 22.12 or newer. No Docker, no database server.

```bash
git clone https://github.com/Falllll/fastlink.git
cd fastlink
npm install
npm run dev
```

- Dashboard: http://localhost:3000
- API and short links: http://localhost:4000

Create an account, shorten a URL and open the short link. The click shows up in the list within about a second.

Every setting has a default. To change one, copy `.env.example` to `.env` (`cp .env.example .env`, or `copy .env.example .env` on Windows) and edit it. To reset local data, stop the servers and delete the `.data/` folder.

## API

All responses are `{ "data": … }` or `{ "error": { "code", "message" } }`.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/:code` | public | Redirect (302, 404 or 410) |
| GET | `/health` | public | Liveness and database check |
| POST | `/api/auth/register` | public | Create an account |
| POST | `/api/auth/login` | public | Start a session |
| POST | `/api/auth/logout` | cookie | End the session |
| GET | `/api/me` | cookie | Current user |
| POST | `/api/links` | cookie or key | Create a link |
| GET | `/api/links` | cookie or key | List your links (cursor pagination) |
| GET | `/api/links/:id` | cookie or key | Get one link |
| PATCH | `/api/links/:id` | cookie or key | Change target or expiry |
| DELETE | `/api/links/:id` | cookie or key | Delete a link |
| GET | `/api/links/:id/stats` | cookie or key | Daily clicks, devices, top referrers |
| GET | `/api/keys` | cookie | List API keys |
| POST | `/api/keys` | cookie | Create a key (full value shown once) |
| DELETE | `/api/keys/:id` | cookie | Revoke a key |

Create a key under **API keys** in the dashboard, then:

```bash
export FL=http://localhost:4000 KEY=fl_...

# Shorten a URL (alias is optional)
curl -X POST $FL/api/links -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"targetUrl":"https://example.com/sale","alias":"spring-sale"}'

# List your links
curl "$FL/api/links?limit=10" -H "Authorization: Bearer $KEY"

# Daily stats for one link (UTC days, inclusive, up to 90 days; add includeBots=true to count bots)
curl "$FL/api/links/<id>/stats?from=2026-12-09&to=2026-12-15" -H "Authorization: Bearer $KEY"
```

A Postman collection with the same requests is in [`postman/`](postman/).

## Tests

```bash
npm run typecheck && npm run lint && npm test && npm run build   # what CI runs
npm run test:coverage                                            # coverage report
npx playwright install chromium                                  # once
npm run test:e2e                                                 # end-to-end flow
```

Line coverage on the core logic (cache, click pipeline, stats, jobs, link resolver, API keys, code generation) is 100%. The end-to-end test registers, shortens a link, opens it, checks the click on the stats page, creates an API key, uses it, revokes it and checks that it's rejected. It also runs axe accessibility checks on the register, links, stats and API keys screens. Stop `npm run dev` before running it, because both use the same Next.js build folder.

## Load tests

Install [k6](https://k6.io), build the API, and start it with production settings and the rate limits off.

Windows (cmd):

```bat
npm run build
cd apps\api
set NODE_ENV=production& set LOG_LEVEL=warn& set REDIRECT_RATE_LIMIT_PER_MIN=0& set LINK_CREATE_RATE_LIMIT_PER_MIN=0
npm start
```

macOS / Linux:

```bash
npm run build
cd apps/api
NODE_ENV=production LOG_LEVEL=warn REDIRECT_RATE_LIMIT_PER_MIN=0 LINK_CREATE_RATE_LIMIT_PER_MIN=0 npm start
```

Then, in another terminal from the repo root:

```bash
k6 run load-tests/redirect-hot.js
```

| Script | What it measures |
|---|---|
| `redirect-hot.js` | 1 000 known codes, warm cache. `RATE=2000` switches to a fixed request rate |
| `redirect-cold.js` | Every request a different code, each once (restart the API first so the cache is empty) |
| `redirect-unknown.js` | `MODE=fixed` repeats 1 000 unknown codes (negative cache), `MODE=unique` never repeats |
| `create-links.js` | Link creation with an API key (`SCENARIO=create`), or checking that the rate limit returns 429 (`SCENARIO=limit`) |

For the "before" rows, start the API with `CACHE_ENABLED=false`, `CLICK_SINK=sync` or `PGLITE_MODE=inline`. Use a fresh `PGLITE_DIR` for each run to get comparable numbers.

## Known limits

- **One process, one connection.** The cache, click queue and rate limits live in memory, and PGlite serves exactly one connection, so all queries run one after another. That's fine for one API process; scaling out needs Redis behind the existing interfaces and a real Postgres. The `DATABASE_URL` path is the same driver code the worker mode uses, but it hasn't been run against a real Postgres server yet.
- **p99 at 5 000 req/s is still 57 ms** in worker mode, from occasional stalls that haven't been tracked down yet. At that rate k6 and the API also compete for the same CPU.
- **Click counting is at-least-once.** If a batch commits but the acknowledgement is lost, the retry can count it twice. Clicks still in the queue when the process crashes are lost; on a normal shutdown they are flushed.
- **Unique visitors exist per day only**, and a restart in the middle of a day starts a new salt, so that day's unique visitors can be over-counted.
- **Top referrers over a date range** are merged from each day's top 10, so a host that is 11th every day doesn't show up.
- **A crashed PGlite worker isn't restarted.** `/health` returns 503 and the process manager has to restart the API.
- `CLICK_SINK=sync` exists only to produce the benchmark row above. It writes to the database inside the request on purpose.

## Project structure

```
fastlink/
├── apps/
│   ├── api/          Fastify API: redirects, REST API, click batcher, background jobs
│   └── web/          Next.js dashboard
├── packages/
│   └── shared/       Zod schemas, types, short-code helpers (used by api and web)
├── e2e/              Playwright end-to-end test
├── load-tests/       k6 scripts and results
├── postman/          Postman collection
└── assets/           Architecture figure and screenshots
```
