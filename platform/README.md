# GetLayers Studio — Platform Monorepo

Production-grade multi-tenant AI website builder: fork a build-verified template, edit it by prompt in a Lovable-style Studio, preview in an opaque sandbox, publish with rollback, and drive everything from MCP.

> **Existing static site is untouched.** The repository root (`../index.html` + `../assets/`) is the original GetLayers export and was not modified. Everything in `platform/` is the new monorepo. The new UI intentionally preserves the original dark cinematic design language, pill buttons, frosted glass surfaces and Onest typography; Phase 1 work adds engineering infrastructure without changing the UI design.

---

## 1. Quick start

**Prerequisites:** Node 22+ (see `.nvmrc`), pnpm 10.32.1 (`corepack enable`), Docker (optional for Postgres/Redis/MailHog).

```bash
cd platform
pnpm install
docker compose up -d      # optional: pgvector Postgres :54322, Redis :6379, MailHog :1025 / UI :8025
pnpm dev                  # Turborepo starts web :3000, mcp :3001 and worker :3002 in parallel
```

Open <http://localhost:3000>. With no `.env` file the stack runs in **zero-config demo mode**:

| Service | URL | Notes |
|---|---|---|
| Web + BFF | http://localhost:3000 | Seeded workspace, JSON store in `apps/web/.data/`, Studio Local Engine, demo plan activation |
| Health | `/health`, `/health/live`, `/health/ready` | JSON with version + checks, `x-request-id` correlation |
| MCP | http://localhost:3001/mcp | Streamable HTTP; `/health`; create a key in Dashboard → MCP |
| Worker | http://localhost:3002/health | BullMQ queue when `REDIS_URL` is set, in-process scheduler fallback otherwise |

Useful single-service scripts: `pnpm dev:web`, `pnpm dev:mcp`, `pnpm dev:worker`, `pnpm build`, `pnpm start:web`, `pnpm test`, `pnpm test:e2e`, `pnpm lint`, `pnpm check-types`, `pnpm db:migrate`, `pnpm db:types`, `pnpm format`, `pnpm clean`.

> **Demo vs production build:** `next build` runs with `NODE_ENV=production`. In strict production (the default when `NODE_ENV=production` and `ALLOW_DEMO_MODE` is unset) env validation **fails the build** if Clerk/Supabase/Razorpay/MCP/Redis variables are missing. For a local production preview/build set `ALLOW_DEMO_MODE=true` (in `apps/web/.env.local` or the shell):
> ```bash
> ALLOW_DEMO_MODE=true pnpm build:web && ALLOW_DEMO_MODE=true pnpm start:web
> ```
> The same variable names apply on Windows PowerShell as `$env:ALLOW_DEMO_MODE='true'`.

---

## 2. Phase 1 foundation (delivered and verified)

Phase 1 delivers the permanent engineering backbone while keeping every pre-existing product feature working.

| Area | Implementation |
|---|---|
| **Monorepo** | Turborepo 2 on pnpm 10 workspaces. Apps: `web`, `mcp`, `worker`. Packages: `shared`, `db`, `ai`, `sandbox`, `deploy`, `ui`, `observability`, `config`. |
| **Dependency catalog** | One version per shared dependency in `pnpm-workspace.yaml` → every package uses `"catalog:"` (react, next, clerk, supabase, razorpay, pino, sentry, bullmq, ioredis, zod, vitest, playwright, eslint, etc.). No hardcoded shared versions. |
| **Turborepo graph** | `turbo.json`: `build` depends on `^build` with `.env*` inputs; `lint` on `^lint`; `check-types` on `^check-types`; `test` on `^build`; `test:e2e` on `build`; persistent `dev`. |
| **Strict TypeScript** | Root `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `exactOptionalPropertyTypes`, `composite`, `declaration`, `declarationMap`, `moduleResolution: bundler`, `verbatimModuleSyntax`, `jsx: preserve`. Every package declares `references` to its internal dependencies. Apps use `noEmit: true`. |
| **Package boundaries** | ESLint 10 flat config (`packages/config/eslint.base.mjs`) enforces import boundaries via `no-restricted-imports`: e.g. `apps/web` importing `apps/mcp` **fails lint** (verified). `shared` has zero internal dependencies; `db`, `ai`, `sandbox`, `deploy`, `ui`, `observability` depend only on `shared`; `mcp`/`worker` never import `web`/`ui`. |
| **Env strategy & validation** | `packages/config/src/env.ts` (`parseEnv`, `EnvValidationError`). `apps/web/src/lib/env.ts`, `apps/web/src/lib/env.client.ts`, `apps/mcp/src/env.ts`, `apps/worker/src/env.ts` validate with Zod and fail fast. No direct `process.env` access outside env modules (`packages/shared/src/env.ts` is the single low-level reader). `.env.example` at root + per app; all `.env*` (except examples) gitignored. |
| **Local stack** | `docker-compose.yml`: `pgvector/pgvector:pg16` Postgres (+ `vector`/`pgcrypto` init), Redis 7, MailHog. |
| **Observability** | `packages/observability`: pino JSON logger (`logger`, `getLogger(component)`), `AsyncLocalStorage` request context (`withRequestContext`, `enterRequestContext`, `getRequestContext`), `redact()` for secrets/emails, `initSentry`/`captureException` with conservative PII defaults. Web logger forwards every `logEvent` through pino and automatically attaches `requestId`/`orgId`/`userId`/`projectId`/`route`/`task`. |
| **Correlation ID** | `apps/web/src/proxy.ts` (Next 16 proxy/middleware) injects/generates `x-request-id` on the forwarded request and echoes it on the response; Clerk middleware runs inside the same proxy when configured. Route entries call `requestContext(request)` which enters the ALS context. Example log line: `{"level":"info","service":"getlayers","component":"web","requestId":"phase1-req-abc123","route":"/health","status":"ok","msg":"health.check"}`. |
| **Sentry** | `@sentry/nextjs` in web: `src/instrumentation.ts` (server + edge, `onRequestError = Sentry.captureRequestError`), `src/sentry.server.config.ts`, `src/sentry.edge.config.ts`, `src/instrumentation-client.ts`. Disabled when DSN is empty. `dataCollection: { userInfo:false, cookies:false, httpBodies:[], urlQueryParams:false }`, `beforeSend` strips user + sensitive headers. `@sentry/node` for mcp/worker via `@getlayers/observability`. |
| **Health endpoints** | Web: `GET /health` (status, version, database), `GET /health/live`, `GET /health/ready` (deep: DB + Redis; 503 when degraded). MCP: `GET /health`. Worker: `GET /health`, `/health/live`, `/health/ready` on `WORKER_HEALTH_PORT` (default 3002). Legacy `/api/health` kept. |
| **Worker** | Long-running Node process (`apps/worker`): BullMQ `Queue`/`Worker` + ioredis; typed job catalogue (`reconcile-billing`), job scheduler (`upsertJobScheduler`), retries with exponential backoff, concurrency, graceful `SIGTERM`/`SIGINT` drain/close, health HTTP server, pino logs. Without `REDIS_URL` it falls back to an in-process scheduler for local dev; `WORKER_RUN_ONCE=true` runs one pass and exits (used by cron/CI). |
| **CI/CD** | `.github/workflows/`: `ci.yml` (lint → check-types → unit tests → build → Playwright E2E smoke with Turborepo cache), `preview.yml` (Vercel web preview + MCP container/Fly slot, health wait, PR comment), `staging.yml` (RLS gate, Supabase migrate, deploy web+mcp, `/health/ready` check), `release.yml` (production environment manual approval, staging dry-run, prod migrations, deploy, Sentry release/source maps, GitHub release, rollback notes), `security.yml` (CodeQL, `pnpm audit --audit-level=high`, Gitleaks), `db-migration-check.yml` (static RLS gate, destructive SQL gate, Supabase dry-run/diff). |
| **Database conventions** | Canonical migrations in `packages/db/supabase/migrations/` (`0001_init.sql`, `0002_phase2_13_hardening.sql`, `0003_rls_reconfigure.sql`; mirrored at `supabase/migrations/`). Every `public` table has explicit `ENABLE` **and** `FORCE` RLS in the same migration set (33 tables); `0003_rls_reconfigure.sql` replaces permissive `FOR ALL` tenant policies with least-privilege policies (tenant SELECT; member writes only on projects; owner/admin writes on workspace config; platform-admin-only writes on billing, entitlements, generations, deployments, sandboxes, usage and audit). `pnpm --filter @getlayers/db check-rls` and `scripts/security-invariants.mjs` fail otherwise. Destructive SQL gate `scripts/check-destructive-sql.mjs`. Dual-claim Clerk helpers (`org_id`/`o.id`, `org_role`/`o.rol`), atomic `consume_entitlement` row-lock RPC, tenant-scoped indexes, storage prefix RLS (`orgs/{org_id}/...`), and 8 pgTAP RLS tests (`packages/db/rls-tests/`). |
| **Shared contracts** | `@getlayers/shared`: `AppError` (with `httpStatus`/`userMessage`/`metadata` aliases), `Result<T,E>` helpers, Zod branded ids (`OrgId`, `UserId`, `ProjectId`, `Slug`), pagination types, `PlatformFeatureFlag` enum, plans/types/schemas/path policy. `@getlayers/config` exports `parseEnv` + eslint/prettier/tsconfig presets. |
| **Templates & standards** | PR template with Phase 1 checklist, `CODEOWNERS` (replace placeholder handles), Prettier config, `.nvmrc`, `Dockerfile` + `fly.toml` for MCP. |

### Verified locally (on this machine)

```text
pnpm turbo run lint          → 11/11 tasks pass (includes boundary rules)
pnpm turbo run check-types   → 11/11 tasks pass (strict TS across all packages & apps)
pnpm turbo run test          → 19/19 tasks pass — 70 tests total
  shared:        14 tests   (path policy)
  ai:             8 tests   (Studio Local Engine, prompt guard, compaction, token budget)
  db:            18 tests   (domain rules, versioning, traversal, tier gating, MCP keys, storage prefix, Clerk mirror sync, support/feedback/analytics, GDPR delete)
  observability:  4 tests   (ALS correlation, pino mixin, redaction)
  sandbox:       12 tests   (command allowlist, egress policy, k8s-gvisor adapter contract)
  web:           14 tests   (Razorpay + Svix HMAC, strict env validation, ZIP/Git ingestion safety)
pnpm turbo run build         → 11/11 tasks pass (Next 16.5.3 production build)
Playwright E2E smoke         → 7/7 pass (health, landing, templates, pricing, sign-in, admin, status/support/team/analytics/sandboxes/providers, support API, unsigned Clerk webhook fail-closed)
Boundary check               → deliberate web → mcp import fails lint (verified)
Security invariants gate     → 183 source files: env isolation + zero `any` in shared/db + RLS ENABLE+FORCE gates
Dependency audit             → `pnpm audit --audit-level=high`: 0 known vulnerabilities (catalog upgraded to zod ^4.6.7, vitest ^5.1.2)
Worker run-once / queue mode → HTTP 200 jobs with pino requestId; Redis connected + BullMQ scheduler
MCP server                   → 11 tools verified end-to-end; workspace keys + Clerk OAuth audience/org checks
API smoke (new phases)       → file write/versions/rollback, traversal blocked, workspace-bound signed preview (tampered org → 401), ZIP template upload → verified → published, GDPR export
RLS + destructive SQL gates  → pass (33 public tables with explicit ENABLE + FORCE row level security)
```

> **Note on pgTAP:** the eight negative RLS tests are committed at `packages/db/rls-tests/` and are wired for `supabase test db` in CI. They were not executed on this machine because no local Supabase/Postgres Auth+Storage stack is linked here; run `supabase start && supabase test db` (or against staging) before production launch.

---

## 2.1 Phase 2–13 upgrade summary

The second implementation pass extended the existing product with the Phase 2–13 requirements while keeping every existing route and UI surface intact:

| Phase | Delivered in this pass |
|---|---|
| **2 — Auth / RLS / storage** | Dual-shape Clerk JWT helpers (`org_id`/`o.id`, `org_role`/`o.rol`), `FORCE ROW LEVEL SECURITY` on all 33 tables, SECURITY DEFINER helpers granted only to `authenticated`, Clerk webhook `POST /api/webhooks/clerk` (Svix raw-body verification, idempotent, 9 events) + `applyClerkWebhookEvent` mirror sync, identity reconciliation cron + worker job, storage RLS policies, `packages/db/src/client.ts` (service vs RLS-bound clients), `packages/db/src/storage/signed-url.ts` prefix/traversal guard, 8 pgTAP RLS tests, onboarding page. |
| **3 — Payments** | Atomic `consume_entitlement` Postgres RPC with `SELECT … FOR UPDATE` via `SupabaseStore.consumeEntitlement`; `subscription.updated` handling path; `payment.failed` inline retry banner in billing UI; billing history retained; demo activation remains clearly labelled. |
| **4 — Templates** | ZIP and public GitHub repo ingestion (`archive.ts`): zip-slip, symlink, absolute/hidden path, binary, file-count, per-file and total size guards; `validateArchiveEntry`/`findSymlinkEntries`; upload form accepts HTML, ZIP or GitHub URL; verified-only publish remains enforced; tests for archive attacks. |
| **5 — Projects / files** | `/projects/[slug]/edit` canonical editor route (same Studio UI as `/studio/[id]`), file APIs (`files`, `write`, `operations`, `versions`, `rollback`), `project_activity_log` table + writes, versioned writes/rollback verified by API smoke. |
| **6 — AI pipeline** | Prompt-injection delimiters (`wrapUntrusted`, `detectInjectionSignals`), deterministic session compaction, pre-flight token budget, tool definitions module including `apply_patch`/`run_command_in_sandbox` allowlist, guarded context builder, per-run token/cost badge in Studio, Good edit / Not quite feedback UI + API. |
| **7 — Sandbox** | Command allowlist (`parseAllowedCommand`), default-deny egress validator, workspace+user-bound signed preview tokens (tampered org returns 401), expired sandbox cleanup cron + worker job, `K8sGvisorSandboxProvider` second adapter contract test. |
| **8 — Editor** | `/projects/[slug]/edit` server route, feedback/token indicators in the existing three-pane Studio, per-file immutable version restore retained. |
| **9 — Deploy** | Existing immutable snapshots/rollback/local+Vercel adapters retained; provider status surface `/admin/providers`; deployment health/logs unchanged. |
| **10 — MCP** | Clerk OAuth JWT acceptance alongside `gl_mcp_` keys: signature/issuer/expiry verified via `@clerk/backend`, strict `aud` match (`MCP_OAUTH_AUDIENCE` or `MCP_PUBLIC_URL`), organization binding enforced; per-workspace Upstash rate limits and audit retained. |
| **11 — Panels** | New user pages `/dashboard/team`, `/dashboard/support`; admin pages `/admin/analytics`, `/admin/support`, `/admin/sandboxes`, `/admin/providers`; aliases `/dashboard/projects`, `/dashboard/templates`, `/admin/organizations`, `/admin/billing/dlq`; audit log filter + CSV export; navigation updated within the existing design language. |
| **12 — Hardening** | GDPR `GET /api/gdpr/export` and `POST /api/gdpr/delete`, `security-invariants.mjs` (env isolation, zero `any`, RLS), `security-review.yml`, `load-test.yml` + dependency-free load script, `backup-drill.yml`, docs in `platform/docs/` (architecture, API, MCP, admin/user guides, troubleshooting, launch checklist, runbooks, compliance templates). |
| **13 — Post-launch** | Public `/status` page with `platform_status_components`; support tickets table/API/UI; generation feedback table/API/model-quality analytics; template usage analytics; k8s-gvisor adapter; operations docs; RUM/status collector jobs remain on the Phase 13 backlog. |

**Still intentionally not claimed as fully exercised here:** live Clerk OAuth/Organisation webhooks, hosted Supabase + pgTAP run, live Razorpay checkout/webhooks, real Sentry delivery, Cloudflare Pages adapter + automatic thumbnail screenshots (Playwright in sandbox), full transactional fork RPC on Supabase, queued deploy/sandbox lifecycle workers beyond cleanup/identity/webhook retry, and GitHub Actions/Vercel/Fly deployment runs. Interfaces, migrations, stores and failure modes exist for these; external accounts/credentials and a hosted environment are required for final sign-off.

---

## 3. Repository structure

```text
platform/
├── apps/
│   ├── web/                    Next.js 16 App Router · public site · Studio · dashboard · admin · BFF
│   │   ├── e2e/                Playwright smoke tests
│   │   ├── public/             fonts (Onest), template covers
│   │   ├── src/app/            routes: (site), (auth), (dashboard), studio, admin, health, api, sites, preview
│   │   ├── src/components/     UI (same design language), admin panels, Studio workspace
│   │   ├── src/lib/            env.ts, env.client.ts, auth.ts, health.ts, logger.ts, services/*, preview-token.ts, rate-limit.ts
│   │   ├── src/instrumentation.ts + instrumentation-client.ts + sentry.*.config.ts
│   │   └── src/proxy.ts        Clerk middleware + x-request-id injection
│   ├── mcp/                    Standalone Streamable HTTP MCP server (env.ts, pino, /health, 11 tools)
│   └── worker/                 BullMQ worker + scheduler + health server (env.ts, pino, graceful shutdown)
├── packages/
│   ├── shared/                 zod schemas, types, plans, path policy, errors, Result, env reader (@getlayers/shared/env)
│   ├── config/                 tsconfig.base.json, src/env.ts (parseEnv), eslint.base.mjs, prettier.json
│   ├── observability/          pino logger factory, AsyncLocalStorage request context, redact, Sentry helper
│   ├── db/                     domain BaseStore, LocalStore (JSON), SupabaseStore, seed templates/data, migrations, scripts
│   ├── ai/                     local deterministic engine + OpenAI/Anthropic/Google/OpenRouter adapters
│   ├── sandbox/                SandboxProvider interface, local HTML verifier, remote HTTP adapter
│   ├── deploy/                 DeploymentProvider interface, local hosting, Vercel static deployment adapter
│   └── ui/                     design tokens + helpers
├── supabase/migrations/        compatibility mirror of packages/db/supabase/migrations/0001_init.sql
├── docker/                     Postgres init (pgcrypto + vector)
├── scripts/                    check-destructive-sql.mjs
├── .github/workflows/          ci, preview, staging, release, security, db-migration-check
├── .env.example · apps/*/.env.example
├── docker-compose.yml · turbo.json · pnpm-workspace.yaml · tsconfig.base.json · eslint.config.mjs
```

**URL-preserving note:** existing routes (`/`, `/templates`, `/pricing`, `/dashboard`, `/studio/[id]`, `/admin`, …) and the approved UI were intentionally kept unchanged. Phase 1 added infrastructure around them; it did not rename or redesign routes.

---

## 4. Environments & secrets

| Environment | Supabase | Clerk | Razorpay | Trigger |
|---|---|---|---|---|
| `local` | local Docker Postgres or JSON demo store | Clerk dev (optional; demo otherwise) | Razorpay test (optional; demo activation otherwise) | developer machine |
| `preview` | staging Supabase project / branch (never production) | Clerk dev | Razorpay test | every PR (`preview.yml`) |
| `staging` | staging Supabase project | Clerk staging | Razorpay test | push to `develop` (`staging.yml`) |
| `production` | production Supabase project | Clerk production | Razorpay live | tag `v*` with manual approval (`release.yml`) |

Rules:
- `.env*` files are gitignored; only `*.example` files are committed.
- Production secrets live in Vercel Environment Variables (or Doppler/1Password Connect) and GitHub Environment secrets — never in the repo.
- `ALLOW_DEMO_MODE=false` in production. Web, MCP and worker env validators fail fast when required variables are missing.
- Preview environments only receive preview/staging scopes; examine the GitHub `preview` environment secrets before enabling preview deploys.

### GitHub configuration required for workflows

| Kind | Names |
|---|---|
| Secrets (repo/preview) | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `FLY_API_TOKEN`, `FLY_MCP_APP_NAME` |
| Secrets (`staging` environment) | `SUPABASE_ACCESS_TOKEN`, `STAGING_SUPABASE_DB_PASSWORD`, `STAGING_SUPABASE_PROJECT_REF`, `STAGING_WEB_URL`, `STAGING_MCP_URL`, `FLY_STAGING_MCP_APP_NAME`, Vercel vars |
| Secrets (`production` environment) | `PROD_SUPABASE_DB_PASSWORD`, `PROD_SUPABASE_PROJECT_REF`, `PROD_WEB_URL`, `PROD_MCP_URL`, `FLY_PROD_MCP_APP_NAME`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_PROJECT_MCP`, Vercel vars |
| Optional repo secrets | `TURBO_TOKEN`, `TURBO_TEAM` (remote cache) |
| Environment protection | `production` requires manual reviewer approval; `staging`/`preview` isolated from production data |

When optional deploy secrets are absent, the workflows skip the remote deploy step with a clear `::notice::` while still running builds/tests/gates.

---

## 5. Observability

### Pino structured logs

Every log line is JSON. Required fields (automatic when inside a request/task context):

```json
{"level":"info","time":1797886155876,"service":"getlayers","component":"web","requestId":"phase1-req-abc123","route":"/health","status":"ok","version":"dev","msg":"health.check"}
```

- `packages/observability/src/logger.ts` — root `logger` + `getLogger(component)`; pino `mixin()` pulls `requestId`, `orgId`, `userId`, `projectId`, `route`, `task` from `AsyncLocalStorage`.
- `packages/observability/src/request-context.ts` — `requestContext` (ALS), `withRequestContext`, `enterRequestContext`, `getRequestContext`, `getRequestId`, `updateRequestContext`.
- `apps/web/src/lib/logger.ts` — `logEvent(level, message, fields)` delegates to pino; `requestContext(request)` enters the ALS store from the `x-request-id` header. `getAuthContext()` adds `orgId`/`userId` via `updateRequestContext`.
- `apps/web/src/proxy.ts` — injects/propagates `x-request-id` on every request/response.
- `apps/mcp`, `apps/worker` — wrap each HTTP request/job in `withRequestContext`, log through pino, and forward `x-request-id` to the web API on MCP calls.
- `LOG_LEVEL` (`debug|info|warn|error`), `SERVICE_NAME`, and `GIT_SHA` drive logs and `/health.version`.

### Sentry

- Web: set `SENTRY_DSN` (server/edge) and `NEXT_PUBLIC_SENTRY_DSN` (browser), plus `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`/`GIT_SHA`. `register()` initialises only when DSN exists; `onRequestError` captures Server Component/route errors. PII: `dataCollection.userInfo=false`, cookies/bodies/query params disabled, user + sensitive headers stripped in `beforeSend`.
- MCP/worker: `@sentry/node` via `initSentry({ dsn, environment, release, component })`. Disabled when DSN is empty.
- CI release: `release.yml` creates Sentry releases and uploads `apps/web/.next` source maps when `SENTRY_AUTH_TOKEN` is configured.
- **Verify with a real DSN:** set `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN`, throw once in a Server Component or route, confirm the event in your Sentry `web` project has the release tag and no user/PII fields. (Not testable here without a live Sentry project.)

### Health contract

```json
{
  "status": "ok",
  "version": "dev",
  "service": "getlayers-web",
  "checks": { "database": "demo_local", "redis": "not_configured" },
  "timestamp": "2026-12-21T20:49:16.008Z"
}
```

`/health/ready` returns HTTP 503 when a dependency check fails, or when a strict-production process has `database != ok` or `redis != ok`. Demo mode honestly reports `demo_local` + `not_configured` and remains ready. Staging/release workflows poll `/health/ready` for up to 120s and fail deployment if it never returns 200.

---

## 6. Worker & queue

`apps/worker` maintains a typed catalogue (`JOB_NAMES` in `src/env.ts`, handlers in `JOB_HANDLERS`). Current job: `reconcile-billing` (calls `POST /api/cron/reconcile` with `CRON_SECRET`; legacy `WORKER_JOBS=reconcile` is accepted as an alias).

- **Queue mode (`REDIS_URL` set):** BullMQ `Queue` + `Worker`, `upsertJobScheduler("scheduler-reconcile-billing", { every: WORKER_INTERVAL_MS })`, optional startup run, concurrency `WORKER_CONCURRENCY`, 3 attempts with exponential backoff, removeOnComplete/Fail caps. Graceful shutdown drains the worker, closes queue and Redis. Ready when Redis ping succeeds.
- **In-process fallback (no `REDIS_URL`):** interval scheduler for local zero-config development; logs a warning that Redis is required outside demo/production. Health reports `redis: "disabled"`.
- **One-shot (`WORKER_RUN_ONCE=true`):** runs every configured job once and exits — useful for Vercel Cron/GitHub Actions/smoke tests.
- Health server on `WORKER_HEALTH_PORT` (default 3002): `/health`, `/health/live`, `/health/ready`.

To add a job: add the name to `JOB_NAMES` + `env.ts` validation, add a handler to `JOB_HANDLERS`, document its retry semantics, and schedule it via `queue.upsertJobScheduler`. No process topology changes required.

---

## 7. Package boundary rules

| From | May import | Must not import |
|---|---|---|
| `apps/web` | any `packages/*` | `apps/mcp`, `apps/worker` (package or relative path) |
| `apps/mcp`, `apps/worker` | `packages/shared`, `db`, `observability`, `config` (declared deps) | `apps/web`, `@getlayers/ui` |
| `packages/shared` | external (`zod`) only | every other internal package/app |
| `packages/db`, `ai`, `sandbox`, `deploy`, `ui`, `observability` | `@getlayers/shared` only | apps and each other |
| `packages/config` | `@getlayers/shared` | apps and other packages |

`pnpm lint` runs ESLint on every package/app with `--max-warnings=0`. `packages/config/eslint.base.mjs` holds the zones; relative imports are also guarded by directory patterns because `no-restricted-imports` matches source text.

---

## 8. Database migrations & RLS gate

- Canonical migration: `packages/db/supabase/migrations/0001_init.sql` (full schema for organizations, profiles, members, subscriptions, entitlements, overrides, templates/files/versions, projects/files/versions, chat, runs, model configs, deployments, domains, sandboxes, Figma lineage, MCP tables, usage/audit, webhook events/DLQ, feature flags).
- Compatibility mirror: `supabase/migrations/0001_init.sql` (same content; kept so earlier docs/scripts referencing the root path keep working).
- Every `public` table has explicit `alter table public.<name> enable row level security` in the same migration. `pnpm --filter @getlayers/db check-rls` is a static CI gate and currently reports `29 public tables, all with explicit RLS enabled`.
- `node scripts/check-destructive-sql.mjs` blocks `drop table`, `drop column`, `truncate`, `alter column … drop` unless explicitly annotated; use expand/contract migrations.
- Apply with `supabase db push --include-all` (or `pnpm db:migrate` which prefers Supabase CLI and falls back to `psql`). Generate types with `pnpm db:types` (requires linked Supabase project).
- Server access uses the Supabase service role and always filters by `auth.orgId`; RLS policies are the second line of defence for direct/Data API access and map Clerk JWT `org_id`/`sub` claims.

---

## 9. Existing product functionality (preserved & improved)

The monorepo already contains the working Phase 2–11 product surfaces built before this Phase 1 hardening pass; they were not removed and continue to build:

- **Public site** with the approved dark cinematic UI: landing, template library/detail, pricing, 13 tools, docs, MCP, Figma, affiliate, contact, cookie policy, sign-in/sign-up.
- **Template Studio** (`/studio/[id]`): three-pane Lovable-style chat + live opaque-origin preview + files/version history, device widths, undo/restore, publish modal, deployment history and rollback.
- **Admin panel** (`/admin`): template upload/verification/publish, strict AI model control (enable, allowed plans, budgets, rate limits, system prompt, default), organizations/plan overrides/suspension, billing DLQ replay + reconciliation, audit logs, feature flags.
- **User dashboard**: projects, usage meters, billing/plan checkout (Razorpay + demo mode), MCP keys/connections/audit, custom domains, settings.
- **Backend**: Clerk auth + Organizations mapping, Supabase/Postgres + local JSON store, Razorpay orders/subscriptions/webhooks/DLQ/reconciliation, entitlement gates, sandbox validation, CSP-sandboxed hosting and signed previews, MCP server with 11 tools and audit/rate limits, local deterministic AI engine + OpenAI/Anthropic/Google/OpenRouter adapters.
- **Demo data**: six build-verified HTML templates (Kova, Nocturne, Juno Arce, Relay, Børeo, Halbach), five model configs (only the built-in engine enabled by default), one seeded project, feature flags.

See `docs` route in the app (`/docs`) for the architecture and API reference.

---

## 10. What still requires external credentials / later phases

Phase 1 provides the pipelines and contracts; the following cannot be fully verified from this machine without external accounts and are marked accordingly:

- Live Clerk sign-in/organisation flows and organisation sync webhooks (Clerk keys not configured; demo fallback verified).
- Supabase-hosted Postgres + RLS execution and `supabase db push` (static RLS/destructive gates pass; no hosted project linked here).
- Live Razorpay checkout and webhook delivery (signature verification unit-tested; demo activation verified).
- Remote sandbox adapter (E2B/Daytona/Modal/self-hosted gVisor) and Vercel deploy provider (interfaces + HTTP adapters compile; no live provider tokens).
- Sentry event delivery/source-map upload (initialisation code + CI step are wired; needs DSN/token).
- GitHub Actions, Vercel preview, Fly.io staging/release deployments, branch protection, environment reviewers and real secret values (workflows and configs are committed; no remote repository/pipeline run from here).
- Preview deployment `apps/mcp` uses a container build; the Fly config expects a per-PR app/slot; adjust names/secrets to your organisation.
- Existing feature routes still use their original `(site)`, `studio`, `admin` folders rather than the Phase 1 example names `(marketing)` / `(editor)` / `(admin)`; URLs and UI were intentionally preserved per the "no UI design changes" constraint.

---

## 11. Phases 14-24 extension (additive delivery)

The platform has been extended with Phases 14-24 without changing Phases 1-13
tables, APIs or criteria:

- **Credits & wallet**: append-only `credit_ledger`, atomic reserve/commit/release/reversal RPCs (local JSON lock + mirrored SQL), credit packages with real Razorpay checkout/verify and demo mode that grants nothing. Dashboard `/dashboard/credits`.
- **Coupons & campaigns**: percentage/fixed/credits/free-trial coupons with rules, atomic global/per-user limits, redemption reversal with compensating entries. Dashboard `/dashboard/rewards`, Admin `/admin/coupons`.
- **Referrals**: codes, `GET /r/:code` click redirect, first/last-touch attribution, risk scoring with held conversions, rule-based rewards, disputes and payout review. Dashboard `/dashboard/referrals`, Admin `/admin/referrals`.
- **Feature policy engine**: versioned plans, per-plan policies, deterministic percentage rollouts, kill switch, workspace/user overrides, revocations, snapshots, evaluation logs and an admin simulator that calls the exact production evaluator. Phase 3 `checkEntitlement` delegates through the new resolver. Dashboard `/dashboard/features`, Admin `/admin/plans`, `/admin/subscriptions`, `/admin/features`.
- **Connectors**: `@getlayers/connectors` with encrypted vault (AES-256-GCM), real provider adapters (GitHub, Vercel, Supabase, Stripe, Cloudflare), OAuth with PKCE/state, actions, multi-step workflows, signed webhooks, rate limits and telemetry. Adapter-less providers stay "coming soon". Dashboard `/dashboard/integrations`, Admin `/admin/connectors`.
- **Managed domains, SSL & Cloudflare**: `@getlayers/domains` and `@getlayers/cloudflare` provide registrar adapters (Cloudflare/Namecheap/Porkbun, fail closed), DNS-over-HTTPS verification, ACME DNS-01 helpers and computed domain status (never fake `active`/`ssl_active`). Dashboard `/dashboard/domains/managed`, `/dashboard/domains/cloudflare`, Admin `/admin/domains`.
- **Deployments & infrastructure**: provider pools, targets, immutable deployment revisions, rollback-as-new-deployment, deployment suspensions, maintenance windows, server/pool maintenance and alerts. Dashboard `/dashboard/deployments`, Admin `/admin/infrastructure`, `/admin/deployments`, `/admin/maintenance`.
- **Finance & admin control plane**: finance report reconciling to persisted rows, reconciliation with repair, interventions log, two-person approvals, system settings, audited impersonation records, model pricing, user/credits management. Every admin mutation is audited; destructive actions require elevated admin permission and a reason (`PLATFORM_ELEVATED_ADMIN_EMAILS` or Clerk claim `platform_admin_elevated`).
- **Activity, notifications & workspace**: unified activity writer + filtered `/dashboard/activity`, notification inbox/preferences (`/dashboard/notifications`), project folders, dashboard widget preferences, workspace members/roles in `/dashboard/settings`.

Full details, workflows A-J, 30 acceptance criteria with evidence, external
dependency matrix and local verification results are in
[`docs/phases-14-24-delivery.md`](docs/phases-14-24-delivery.md). New runbooks
are under `docs/runbooks/` (`credits-and-coupons`, `referrals-and-fraud`,
`connectors`, `domains-and-ssl`, `deployments-and-infrastructure`,
`finance-reconciliation`). API additions are listed in
[`docs/api-reference.md`](docs/api-reference.md).

Local verification for this extension (demo env `ALLOW_DEMO_MODE=true`,
`NEXT_PUBLIC_APP_URL=http://localhost:3000`):
- `pnpm lint`: 14/14 tasks pass.
- `pnpm check-types`: 14/14 tasks pass (strict TS).
- `pnpm test`: 25/25 tasks pass; web 28/28 tests including 14 new Phase 14-24
  integration tests; `@getlayers/connectors` 4, `@getlayers/domains` 3,
  `@getlayers/cloudflare` 2 new package tests pass.
- `pnpm build`: 14/14 tasks pass (with `ALLOW_DEMO_MODE=true`).
- Playwright E2E: 11/11 pass (7 existing smoke + 4 new Phase 14-24 page/API/flow
  checks in `apps/web/e2e/phase14-24.spec.ts`).
- `node scripts/security-invariants.mjs`: 317 source files green; 168 public
  tables with RLS ENABLE + FORCE in the same migration.
- `node scripts/check-destructive-sql.mjs`: 38 migration files green.
- Root static site (`../index.html`, `../assets/`) unchanged.
- Live provider legs (Clerk production, hosted Supabase + pgTAP, Razorpay live,
  Cloudflare, GitHub/Vercel/Supabase OAuth, Namecheap/Porkbun/Cloudflare
  Registrar, ACME, Vercel deploy) require real credentials in `.env` and fail
  closed locally until those are supplied.

---

## 12. Phases 25-35 extension (AI development runtime, Studio, security operations)

The platform has been extended additively with Phases 25-35 without modifying
Phases 1-24 tables, APIs or behaviour:

- **AI development runtime**: `@getlayers/agent-runtime` executes a 26-step
  orchestrator (auth/ownership/entitlement/credits/security risk/context
  resolution/planning/tool authorization/implementation/validation/preview/
  approval/commit) with deterministic task classifier approval levels (1 visual,
  2 normal, 3 explicit user approval, 4 platform admin). Remote model routing is
  per-task-category with capability requirements, explicit fallback only, privacy
  policies and fail-closed behaviour.
- **Full-stack project intelligence & changesets**: manifest detection, Source
  Access Broker (sensitive path exclusion, session permissions, redaction),
  staged changesets, 14-step validation, Level 1-4 approvals, approval
  expiry, commit and rollback-as-new-changeset. Summaries never expose source.
- **Studio workspace**: `/studio` and `/studio/editor/[projectId]/{preview,
  changes,history,integrations,security,settings,deployments}` — instruction
  panel, opaque preview pane, inspector, operations, changesets and session
  grants. Classic `/studio/[id]` remains unchanged.
- **Secure agent terminal**: structured executable+args only, allowlisted
  profiles, policy precedence, dangerous-operation detection, default-deny
  egress with metadata/private range blocking, resource budgets, output
  redaction. Live remote runner is `BLOCKED_BY_EXTERNAL_DEPENDENCY`.
- **Isolated preview streaming**: opaque stream URL + hashed session-bound
  ticket, viewport/input validation, TTL cleanup; live remote browser provider is
  `BLOCKED_BY_EXTERNAL_DEPENDENCY`.
- **MCP/connector/skill grants**: unified tool gateway with session-scoped
  grants, least privilege, skill manifest integrity hashes, pending skills
  non-executable, admin approval queue.
- **Security Operations Centre**: `/admin/security/*` live sessions, agent
  sessions, terminal inspector, command events, threat detection, red alert
  outbox, incidents, blocked operations, revocations, policies, models, tools,
  connectors, audit, settings; `/admin/agents/{terminal-policies,
  network-policies,skills}`, `/admin/models/routing`, and additive Level 4
  changeset approvals on `/admin/approvals`.
- **Emergency intervention / kill switch**: distributed per-subsystem revocation
  with confirmation, verification escalation and 5s SLA; global controls;
  reversible account suspension and workspace quarantine preserving data.
- **Adversarial security**: instruction hierarchy, prompt-injection/exfil
  detection, secret redaction, source-disclosure refusal, output contract,
  break-glass MFA + dual-approval source inspection.

Full ledger, guardrails, external dependency matrix and workflows are in
[`docs/phases-25-35-delivery.md`](docs/phases-25-35-delivery.md); detailed
evidence is in
[`docs/verification/phase-25-35-evidence.md`](docs/verification/phase-25-35-evidence.md).
Runbook: [`docs/runbooks/ai-runtime-security.md`](docs/runbooks/ai-runtime-security.md).
New env vars are documented in `.env.example` (Phases 25-35 block), including
`AGENT_TERMINAL_RUNNER_*`, `PREVIEW_STREAM_PROVIDER_*`,
`SECURITY_ALERT_WEBHOOK_*`/`SECURITY_ALERT_*`, `AGENT_MODEL_PROVIDER_*` and
worker job intervals (`WORKER_JOBS` now includes `security-alerts`,
`preview-cleanup`, `termination-verify`).

Local verification for Phases 25-35 (demo env `ALLOW_DEMO_MODE=true`,
`NEXT_PUBLIC_APP_URL=http://localhost:3000`):
- `pnpm lint`: 22/22 tasks pass.
- `pnpm check-types`: 22/22 tasks pass (strict TS).
- `pnpm test`: 41/41 tasks pass; web 20 files / 68 tests (including 12 Phase 25-35
  integration tests, 9 completion tests and 19 executable Phase 34/35 security &
  workflow specs under `tests/security` and `tests/e2e/workflows`), plus 8 new
  package suites (39 tests).
- `pnpm build`: 22/22 tasks pass.
- Playwright E2E: 14/14 pass (7 smoke + 4 Phase 14-24 + 3 Phase 25-35).
- `node scripts/security-invariants.mjs`: 482 source files green; 215 public
  tables RLS ENABLE + FORCE.
- `node scripts/check-destructive-sql.mjs`: 72 migration files green.
- Remote terminal runner, isolated preview provider, external model provider,
  transactional alert email webhook, live Clerk revocation and hosted Supabase
  execution require real credentials and are documented as
  `BLOCKED_BY_EXTERNAL_DEPENDENCY`; all fail closed locally.


---

## Internal Reference (Moved from Public `/docs`)

### Repository Layout

```text
platform/
├── apps/
│   ├── web/        Next.js 16 App Router · BFF · Studio · admin · dashboard
│   ├── mcp/        Standalone MCP server (Streamable HTTP)
│   └── worker/     Reconciliation / cron worker
├── packages/
│   ├── db/         Domain store · local JSON + Supabase Postgres adapters
│   ├── ai/         Model gateway · prompts · built-in local engine
│   ├── sandbox/    SandboxProvider interface · local + remote adapters
│   ├── deploy/     DeploymentProvider · local hosting + Vercel adapter
│   ├── shared/     Zod schemas · types · plans · path policy · errors · env reader
│   ├── ui/         Design tokens · helpers
│   ├── observability/ pino logger · AsyncLocalStorage request context · redact · Sentry
│   └── config/     Shared strict TS preset · env parser · ESLint/Prettier presets
└── packages/db/supabase/migrations/  Full Postgres schema, RLS, storage policies
```

### API Endpoint Reference

```text
GET    /api/health
GET    /api/me
GET    /api/templates?search=&category=
POST   /api/templates                       (platform admin)
PATCH  /api/templates/:id                   (platform admin)
POST   /api/templates/:id/publish           (platform admin)
POST   /api/templates/:id/reverify          (platform admin)
DELETE /api/templates/:id                   (platform admin)

GET    /api/projects
POST   /api/projects                        { templateId, name? }
GET    /api/projects/:id                    project + files + messages + models + deployments
PATCH  /api/projects/:id                    { name?, description?, status?: "archived" }
DELETE /api/projects/:id                    archive project
POST   /api/projects/:id/chat               { prompt, modelConfigId?, idempotencyKey? }
POST   /api/projects/:id/deploy             { provider?: "local"|"vercel", idempotencyKey? }
POST   /api/projects/:id/rollback           { deploymentId }
GET    /api/projects/:id/files/restore?path= file versions
POST   /api/projects/:id/files/restore      { versionId }
POST   /api/projects/:id/preview-url        signed preview (15 min)

GET    /sites/:projectId[?d=:deploymentId]  hosted site (CSP sandbox)
GET    /preview/:projectId?exp=&token=      signed preview (CSP sandbox)

POST   /api/billing/checkout                { plan: "pro"|"enterprise", billingOption }
POST   /api/billing/verify                  Razorpay signature verification
POST   /api/billing/demo-activate           demo mode only
POST   /api/billing/razorpay/webhook        raw-body HMAC verified webhook

GET/POST /api/mcp/keys                      list / create MCP API key
DELETE /api/mcp/keys/:id                    revoke key
GET/POST /api/mcp/connections               list / register MCP client URL
DELETE /api/mcp/connections/:id
GET/POST /api/domains                       list / add custom domain
POST   /api/domains/:id                     verify CNAME
DELETE /api/domains/:id
POST   /api/internal/mcp/execute            MCP tool gateway

POST   /api/admin/models                    create model config
PATCH  /api/admin/models/:id                update model config
DELETE /api/admin/models/:id                delete or disable
POST   /api/admin/orgs/:id/plan             manual plan override (audited)
POST   /api/admin/orgs/:id/suspend          suspend / unsuspend
PUT    /api/admin/flags/:key                toggle feature flag
POST   /api/admin/billing/reconcile         reconcile Razorpay subscriptions
POST   /api/admin/dlq/:id/replay            replay failed webhook
GET/POST /api/cron/reconcile                worker reconciliation (CRON_SECRET)
```
