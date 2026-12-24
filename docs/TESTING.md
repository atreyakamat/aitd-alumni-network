# Testing & TDD Workflow

AIEM Connect is developed test-first. Every behaviour change starts with a failing test.

## Run everything with one command

```
npm run verify                  # lint, type checks, server unit/integration/security/contract, client, tooling tests, dependency audit (about 10 minutes)
npm run verify -- --fast        # lint, type checks, server unit, client, tooling tests (about 3 minutes)
npm run verify -- --all         # all of the above plus the production build, the browser tests and the live permission probe
npm run verify -- --only client,lint    # or --skip audit, --list to see the checks, --bail to stop at the first failure
```

It prints one table (PASS / FAIL / SKIP, time, test counts) and writes `verify-report/verify-all/report.md`, `report.json` and one log per
check. Nothing starts Docker. The browser tests and the live probe need the app running and are skipped, with the reason, when it is not:

```
# after `npm run db:seed:demo -w server` (see "Demo data" below); passwords come from the environment only
RBAC_ADMIN_EMAIL=super.admin@demo.aiem.test RBAC_ADMIN_PASSWORD=... \
RBAC_PLAIN_ADMIN_EMAIL=admin@demo.aiem.test RBAC_PLAIN_ADMIN_PASSWORD=... \
RBAC_MEMBER_EMAIL=member1@demo.aiem.test RBAC_MEMBER_PASSWORD=... \
E2E_ADMIN_EMAIL=super.admin@demo.aiem.test E2E_ADMIN_PASSWORD=... npm run verify -- --with-e2e --with-live
```

Run the production build by itself while the web app is stopped (`next build` and a running `next start` share the `.next` folder).
The Docker and Kafka proof is separate ([DOCKER_TEST_GUIDE.md](DOCKER_TEST_GUIDE.md)) and runs on a Docker machine or in GitHub CI.

## Demo data

`npm run db:seed -w server` creates the base data (membership tiers, chapters, the first administrator, a few sample members).
`npm run db:seed:demo -w server` adds what is needed to try every screen and every state: a review queue with a fresh, a waiting and an
overdue registration plus a rejected one, a college alumni list on which one applicant is an exact match and one a probable match, eight members,
one administrator of each level (chapter admin, admin, super admin) and a few notification settings. Everything is under `@demo.aiem.test` or
the `DEMO-` enrolment prefix, running it again changes nothing, and it prints the sign-in addresses. The password is `Demo@12345` unless you set
`DEMO_SEED_PASSWORD`; **in production it refuses to run without a strong `DEMO_SEED_PASSWORD`** (12+ characters, not a placeholder), so a published
password never reaches a real database (use it for staging only, see [STAGING.md](STAGING.md)). Its test is `server/tests/integration/seed-demo.int.test.ts`.

## Test layers

| Layer | Location | Runs against | Command (from `server/`) |
|---|---|---|---|
| Unit (services, controllers, utils, middleware) | `server/src/__tests__/**` | Deep-mocked Prisma (`tests/setup.ts`) | `npm test` |
| Route-level RBAC matrix | `server/tests/routes/rbac-matrix.test.ts` | Real Express app, mocked Prisma | `npm test` |
| Contracts (API reference freshness, notification links resolve to client pages) | `server/tests/docs/`, `server/src/__tests__/utils/clientLinks.test.ts` | Live router, client `app/` tree | `npm test` |
| Integration (end-to-end HTTP + DB) | `server/tests/integration/*.int.test.ts` | Real PostgreSQL 17 (embedded, auto-started, no Docker) | `npm run test:integration` |
| Security regressions (authorization, input handling, auth/payments/realtime; each finding in [SECURITY_AUDIT.md](SECURITY_AUDIT.md) has a test that fails without its fix) | `server/tests/security/**/*.sec.test.ts` | Real PostgreSQL 17 (embedded) | `npm run test:security` |
| Client/server contract (every client call vs the router and zod schemas; all routes driven with valid, invalid and fuzzed input) | `server/tests/contract/` | Real PostgreSQL 17 (embedded) | `npm run test:contract` (regenerate the call inventory with `npm run contract:inventory`) |
| Production configuration (start-up guard, database checks, Redis-backed rate limits) | `server/src/__tests__/config/`, `server/src/__tests__/utils/redisRateLimitStore.test.ts`, `server/tests/app/rateLimitRedis.test.ts` | Pure functions, a fake Redis, mocked Prisma | `npm test` |
| Frontend unit/component | `client/src/**/*.test.ts(x)` | Vitest + Testing Library (jsdom) | `npm test` (in `client/`) |
| Frontend security (safe links, security headers, route gating, token hygiene) | `client/src/__security__/`, `client/src/lib/__tests__/safe-url.test.ts`, `client/src/__tests__/next-config-headers.test.ts` | Vitest | `npm test` (in `client/`) |

Go-live commands (see [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md)): `npm run secrets -w server` prints fresh secrets,
`npm run preflight -w server -- --env-file ../.env` checks the configuration and the database as production will see them, and
`npm run verify:deploy -w server -- --web https://<domain>` runs read-only checks against the live site.

Other useful commands:

```bash
npm run typecheck        # server: src + tests
npm run test:coverage    # server unit coverage report (server/coverage)
npm run test:all         # unit + integration + security + contract
```

## Docker and Kafka verification

The application tests above do not need Docker. The deployment itself (compose, Kafka, nginx, the images) is proved by a separate suite that runs
the real stack with a mail catcher: `npm run docker:verify` (guide: [DOCKER_TEST_GUIDE.md](DOCKER_TEST_GUIDE.md)). Its own unit tests, which run every gate
against an in-memory stand-in and plant defects to prove each gate can fail, need no Docker: `npm run test:scripts`. GitHub CI runs both
([workflow](../.github/workflows/docker-verify.yml)).

## End-to-end tests (browser)

`e2e/` holds Playwright specs that drive a real browser against a RUNNING stack: public pages, the private-platform redirects
(a visitor is sent to `/login?next=...`), guest donations, the register -> approve -> sign-in journey, and an axe scan
(WCAG 2 A/AA; serious and critical violations fail the test). CI runs them in `.github/workflows/e2e.yml`.

```
npm run e2e                                   # defaults: web http://localhost:3005, API http://localhost:5050/api
E2E_BROWSER_CHANNEL=chrome npm run e2e        # use the installed Chrome instead of downloading Chromium
E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... npm run e2e   # also runs the member journey (it registers one throw-away member)
npx playwright test --project=mobile          # 375 px wide
```

The first time on a machine without Chrome: `npx playwright install chromium`. Set `E2E_BASE_URL` / `E2E_API_URL` to aim at a
staging stack; never aim the member journey at production (it creates a registration).

## Load test

`npm run load:test -- --email <test account> --password <password>` sends controlled GET traffic (about 20 requests/second for 30 seconds) to the
read-heavy endpoints and reports p50/p95/p99 and errors per endpoint; it fails when an endpoint is slower than p95 500 ms or fails more than 1 %.
The API limits every address to 300 requests per 15 minutes and refuses `DISABLE_RATE_LIMIT` in production, so run it against a second local
instance without the limiter (development mode only): `cd server && PORT=5051 DISABLE_RATE_LIMIT=true node dist/index.js`, then
`--api http://localhost:5051`. The tool refuses non-local addresses unless `--allow-remote`, caps the rate at 50 requests/second and sends only GET
requests. Measured on 2026-11-12 with the demo database (a dozen members): every endpoint p95 under 40 ms. A realistic test needs a realistic amount of
data: seed a scratch database before drawing conclusions about directory and search at scale.

## The TDD loop

1. **Red** – write the test for the behaviour the PRD requires (including the role/ownership rule and every error branch).
2. **Green** – make the smallest change that passes.
3. **Refactor** – clean up with the suite green.

### Adding an API endpoint

1. Add the route to the `MATRIX` in `server/tests/routes/rbac-matrix.test.ts` with its access level
   (`public`, `optional`, `auth`, `chapterAdmin`, `admin`, `superAdmin`). The suite **fails if any registered
   route is unclassified**, so access control is always an explicit decision.
2. Write service tests (`src/__tests__/services/<name>.test.ts`) using `prismaMock` from `tests/helpers`.
3. Implement the service, controller and route.
4. For multi-step flows, or anything that relies on raw SQL or database semantics (case-insensitive search,
   the map's distance query), add an integration test in `tests/integration/`.
5. Run `npm run docs:api` to regenerate `docs/API_REFERENCE.md`. `tests/docs/api-reference.test.ts` fails while it is stale.

## Role-based access control

* Hierarchy: `MEMBER < CHAPTER_ADMIN < ADMIN < SUPER_ADMIN` – defined once in `server/src/config/permissions.ts`.
* Route guards: `authenticate`, then `isChapterAdmin` / `isAdmin` / `isSuperAdmin` (`requireRole`) in `src/middleware/auth.ts`.
* The role is re-read from the database on every request, so promotions, demotions and deactivations apply immediately.
* Ownership rules (e.g. "owner or admin may edit") are enforced in services and covered by service tests.
* User management rules: admins manage only users below them; super admins manage anyone; nobody changes their own role or status.
* Chapter admins may edit only their own chapter and create events only for it.

## Test helpers (`server/tests/helpers`)

```ts
import { api, authAs, prismaMock, mockReqRes } from '../../tests/helpers';

const { header } = authAs('ADMIN');          // arranges the authenticated user
prismaMock.user.findMany.mockResolvedValue([]);
const res = await api().get('/api/admin/users').set('Authorization', header);
```

## Integration database

`tests/integration/globalSetup.ts` starts a throwaway PostgreSQL 17 from the `embedded-postgres` npm package
(binaries ship with the package; no download at runtime) on a free port with a temporary data directory, then runs
`prisma migrate reset`. `admin-rbac.int.test.ts` also checks that the migrations match `schema.prisma` (no drift).
To use an existing server instead, set `TEST_DATABASE_URL`, e.g.
`postgresql://postgres:testpassword@127.0.0.1:5432/alumni_test` (CI uses a `postgres:17-alpine` service container).

Suites: `auth-lifecycle`, `admin-rbac`, `payments`, and `geo-search` (haversine + bounding-box nearby query,
antimeridian handling, ~1 km location rounding, case-insensitive directory and skill matching).

## Local development without Docker

```bash
npm run db:local -w server        # embedded PostgreSQL 17 on 127.0.0.1:5433; data kept in server/.local-pg (--fresh wipes it)
# in server/.env: DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5433/alumni_connect"
npm run db:deploy && npm run db:seed   # from repo root
npm run dev                            # API :5000 + web :3000
```

Redis is optional; without `REDIS_URL` the response cache is disabled.

## PostgreSQL notes for tests

* String filters are case-sensitive in PostgreSQL. Services use the `ilike()` helper (`src/utils/helpers.ts`), which
  produces `{ contains, mode: 'insensitive' }`; unit tests assert that shape.
* `Prisma.Sql#sql` renders placeholders as `?` regardless of the database, so raw-SQL assertions match `\?`.
