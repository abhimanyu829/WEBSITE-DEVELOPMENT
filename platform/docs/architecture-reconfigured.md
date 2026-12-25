# GetLayers Studio — Reconfigured Phase Architecture (Phases 1–13)

This document is the authoritative architecture after the full Phase 1–13 reconfiguration pass. It describes how each phase is wired together, the invariants that must never be violated, the failure modes that fail closed, and the automated gates that keep the system error-free.

---

## 1. Non-negotiable invariants

1. **Tenant boundary = Clerk Organization.** Every server query derives `org_id` from the authenticated session (`getAuthContext`), never from request body/query. Postgres RLS helper functions read v1 (`org_id`, `org_role`, `o.rol`) and v2 (`o.id`, `o.rol`) claims via `coalesce`.
2. **RLS is ENABLED and FORCED on every `public` table.** 33 tables, verified statically by `scripts/check-rls.mjs` and `scripts/security-invariants.mjs`. Least-privilege policy matrix is in `0003_rls_reconfigure.sql`.
3. **Control plane never executes AI-generated code.** Validation is static; previews and hosted sites run in opaque-origin CSP sandboxes with `connect-src 'none'`. Remote sandboxes (E2B/Daytona-compatible or Kubernetes + gVisor) implement the `SandboxProvider` contract.
4. **Every external integration fails closed.** Missing credentials, invalid signatures, wrong OAuth audience, missing entitlements, disabled models, provider outages, and verification failures reject the operation with a structured error; nothing silently degrades or falls back to a weaker model.
5. **All shared versions live in pnpm catalog.** No hardcoded cross-package shared dependency versions.
6. **Package boundaries are lint-enforced.** `apps/web` cannot import `apps/mcp`/`apps/worker`; service apps cannot import `web`/`ui`; libraries only depend on `shared`; `shared` has zero internal dependencies.
7. **Only env modules read `process.env`.** Web/MCP/worker validate with Zod at startup (`env.ts`); production outside explicit demo mode fails fast when required keys are missing.
8. **No explicit `any` in `packages/shared` or `packages/db`.**
9. **Every phase gate runs in CI, not only locally.** `ci.yml`, `security.yml`, `security-review.yml`, `db-migration-check.yml`, `load-test.yml`, `backup-drill.yml`.

---

## 2. Reconfigured topology

```text
                         ┌──────────────────────────── CONTROL PLANE ────────────────────────────┐
Browser / Agent ────────►│ apps/web (Next.js 16 App Router, React 19)                              │
  Clerk session          │  proxy.ts: Clerk middleware + x-request-id injection                    │
  or OAuth/Bearer        │  Route groups: (site) public · (auth) · (dashboard) · (editor) · admin  │
                         │  BFF route handlers ─► lib/services/* (authz, entitlements, audit)      │
                         │  Studio: chat · opaque-origin preview · files/versions · deploy · AI    │
                         │  Admin: templates · models · orgs · billing · analytics · flags · ops   │
                         └───────┬───────────────────┬─────────────────────┬───────────────────────┘
                                 │                   │                     │
                 ┌───────────────▼──────┐  ┌─────────▼──────────┐  ┌───────▼────────────────┐
                 │ Clerk (auth/orgs)     │  │ Supabase Postgres  │  │ Razorpay (billing)      │
                 │ webhooks (Svix)       │  │ RLS ENABLED+FORCED │  │ orders/subscriptions    │
                 └───────────────┬──────┘  │ Storage (orgs/...) │  │ webhook HMAC + DLQ      │
                                 │         └─────────┬──────────┘  └───────┬────────────────┘
                                 │                   │                     │
┌────────────────────────────────┴───────────────────┴─────────────────────┴─────────────────────┐
│ apps/worker (long-running Node)                     apps/mcp (Streamable HTTP, standalone)       │
│  BullMQ + ioredis · job scheduler · /health :3002   POST /mcp · /health :3001 · 11 tools        │
│  reconcile-billing · reconcile-identity             API keys (gl_mcp_) or Clerk OAuth JWT       │
│  retry-dlq-webhooks · sandbox-orphan-cleanup        forwards to /api/internal/mcp/execute       │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
                         │
                         ▼
                         ┌──────────────────────────── DATA PLANE ───────────────────────────────┐
                         │ Sandbox runtime (local static verifier / remote service / k8s-gvisor) │
                         │ Immutable deployment snapshots · CSP-sandboxed hosting /sites/:id    │
                         │ Opaque-origin previews /preview/:id?org=&exp=&uid=&token=           │
                         └────────────────────────────────────────────────────────────────────────┘
```

### Monorepo packages

| Package | Responsibility | Key modules |
|---|---|---|
| `@getlayers/shared` | Domain contracts, plans, schemas, errors, path policy, Result, env reader (`./env`) | `plans.ts`, `schemas.ts`, `types.ts`, `path-policy.ts`, `domain.ts`, `result.ts`, `auth` ids |
| `@getlayers/config` | Strict TS preset, env parser, ESLint/Prettier presets | `tsconfig.base.json`, `eslint.base.mjs`, `src/env.ts` |
| `@getlayers/observability` | pino logger, AsyncLocalStorage request context, redaction, Sentry helper | `logger.ts`, `request-context.ts`, `redact.ts`, `sentry.ts` |
| `@getlayers/db` | Domain `BaseStore`, `LocalStore`, `SupabaseStore`, Clerk mirror sync, storage helpers, migrations/RLS tests | `base-store.ts`, `supabase.ts`, `local.ts`, `client.ts`, `storage/signed-url.ts`, `security` migrations |
| `@getlayers/ai` | Local deterministic engine, provider adapters, prompt guard, compaction, token budget, tool definitions | `local-engine.ts`, `gateway.ts`, `prompt-injection-guard.ts`, `session-compaction.ts`, `token-budget.ts`, `tools/definitions.ts` |
| `@getlayers/sandbox` | `SandboxProvider` contract, static verifier, remote HTTP adapter, command allowlist, egress policy, k8s-gvisor adapter | `index.ts`, `security/*`, `adapters/k8s-gvisor.ts` |
| `@getlayers/deploy` | `DeploymentProvider` contract, local hosting, Vercel adapter, provider listing | `index.ts` |
| `@getlayers/ui` | Design tokens + formatting/class helpers | `index.ts` |

---

## 3. Request path & error pipeline

1. **Edge (`apps/web/src/proxy.ts`)**: injects/propagates `x-request-id`; runs Clerk middleware only when Clerk keys exist; no business logic or DB access.
2. **Route handler**: calls `requestContext(request)` (enters ALS), then `requireAuthContext()` / `requirePlatformAdmin()`; server components do the same via layouts.
3. **Service**: validates body with Zod, applies entitlement/feature-flag checks, performs domain operation, writes audit/usage, logs with `logEvent`.
4. **Errors**: throw `AppError(code, userMessage, httpStatus, details)`; `handleApiError` returns `{ error: { code, message, details? } }`. Unknown errors become `INTERNAL_ERROR` with a generic production message and are logged as structured error events.
5. **Database**: BFF uses `SupabaseStore` with service role and explicit `org_id` filters; RLS is defence in depth for Data API, Storage signed URLs and any future browser-direct access.
6. **Logging**: every pino line carries `service`, `component`, `requestId`, and (when authenticated in ALS) `orgId`, `userId`, `route`/`task`, `durationMs`. `redact()` masks secrets, cookies, signatures and emails.

---

## 4. Phase-by-phase reconfigured design

### Phase 2 — Authentication, multi-tenancy, database, RLS, storage
- **Identity mirror**: `organizations`, `profiles`, `organization_members`. `getAuthContext` resolves Clerk session → internal UUIDs via `store.ensureIdentity`, activates ALS org/user context, exposes plan + `isPlatformAdmin` + `role`.
- **Clerk webhook**: `POST /api/webhooks/clerk` verifies raw body via Svix (`verifyClerkWebhook`), parses only after verification, deduplicates on `(provider, svix-id)` in `webhook_events`, applies nine events through `applyClerkWebhookEvent`, logs failures to `webhook_dlq`.
- **Reconciliation**: `POST /api/cron/reconcile-identity` pulls Clerk users/orgs/memberships and upserts them; worker runs it every cycle. Missing membership rows are repaired idempotently; drift is audited (`identity.reconciled`).
- **RLS policy matrix (0002 + 0003)**:
  - 33 public tables `ENABLE` + `FORCE` RLS.
  - Tenant `SELECT` for active-org members or platform admin.
  - `projects`: members can insert/update (never change `org_id`), owner/admin delete.
  - Workspace config (`custom_domains`, MCP connections/keys, saved looks, Figma frames): owner/admin writes.
  - Billing, entitlements, overrides, project versions, chat sessions, generation runs, deployments, sandboxes, MCP audit, usage events: tenant read; platform admin writes only. Server service role handles all normal writes after auth/entitlement checks.
  - Platform tables (`webhook_events`, `webhook_dlq`, `feature_flags`, `platform_status_components`): admin write / public read for status.
- **Storage**: private buckets `template-assets`, `project-files`, `deployment-artifacts`; public `thumbnails`. Object path convention `orgs/{org_id}/...`, validated in code (`assertOrgObjectPath`) before Storage; signed URLs created only with the user-scoped RLS client (`createPublicClient` + `createSignedUrl`), never service role.
- **Negative tests**: eight pgTAP files under `packages/db/rls-tests/` cover cross-tenant read/insert/update, org migration, missing org, role escalation, storage prefix and traversal. `supabase test db` is the CI/launch gate.

### Phase 3 — Payments, subscriptions, entitlements
- **Checkout**: `POST /api/billing/checkout` → Razorpay subscription when plan id env is configured, otherwise one-time order (Pro monthly/yearly fallback) or Full Stack lifetime order. Browser checkout returns payment ids to `/api/billing/verify` for HMAC-SHA256 signature verification.
- **Webhook**: `POST /api/billing/razorpay/webhook` reads raw body, verifies `x-razorpay-signature` with timing-safe HMAC; event id = header, else payload id, else `sha256(rawBody).slice(0,40)`. Idempotent via `webhook_events`. Handles subscription activated/charged/resumed/updated/cancelled/paused, order.paid, payment.captured, payment.failed. Failures → DLQ + HTTP 500 so Razorpay retries.
- **Source of truth**: `subscriptions`, `entitlements`, `plan_overrides`. `materializeEntitlements(orgId)` is the only writer of entitlement rows (called by plan changes, webhook, reconcile, demo activation). `getEntitlements` applies active `plan_overrides` and resets counters per UTC month.
- **Atomic usage**: `checkEntitlement` is the fast pre-check; consumption on Supabase uses `consume_entitlement(org, feature, amount)` PL/pgSQL with `SELECT … FOR UPDATE`; boolean features gate without increment; project limit is recomputed from active projects.
- **Reconciliation & DLQ**: worker `reconcile-billing` compares active Razorpay subscriptions with local plan/period and repairs drift; `retry-dlq-webhooks` retries Razorpay and Clerk DLQ entries (max 5 attempts); admin can replay manually. Billing UI shows payment-failed retry state and history.

### Phase 4 — Template catalog, ingestion, build verification
- **Catalog**: public library/search/filter, template detail with sandboxed preview, prompt blueprint, tier gating (`free < pro < enterprise` enforced at fork).
- **Admin ingestion**: raw HTML, self-contained ZIP, or public GitHub repo URL (shallow clone, timeout, no prompts). Guards: compressed ≤5 MB, uncompressed ≤15 MB, per-file ≤2 MB, ≤100 files, no zip-slip/absolute/backslash/control/hidden paths/symlinks/binary files; optional `package.json` must be valid JSON with a name; `index.html` required. Git ignores `.git`, `node_modules`, hidden entries; symlinks rejected.
- **Verification**: `validateStaticArtifact` checks complete HTML, `<title>`, viewport meta, no external scripts/stylesheets, no `javascript:` URLs, size limits. Only `passed` templates can be published; re-verify unpublishes failures. Audit every publish/unpublish/edit/delete; templates used by projects cannot be deleted.
- **Thumbnail**: served via configured thumbnail URL/fallback; automatic headless screenshot in sandbox remains a Phase 12/13 hosting integration item (needs browser-enabled sandbox).

### Phase 5 — Projects, file tree, versioning
- **Fork**: `createProjectFromTemplate` enforces template publish state, plan tier, `project_limit`; copies files into `project_files`, writes initial `project_file_versions`, creates chat session, links site metadata. On Supabase, domain writes are service-role sequential operations; `project_file_versions` are immutable.
- **Paths**: `validateProjectPath` normalises backslashes, rejects `..`, absolute/drive paths, hidden segments, reserved names, control characters, unsupported characters, >240 chars. Used by manual writes, batch ops, AI tool apply, template ingestion, ZIP/Git.
- **APIs**: `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, files list/read, write, operations, versions, rollback, restore, canonical editor `/projects/[slug]/edit`, alias `/studio/[id]`. Batch operations validate every op before any write; rollback creates a new version rather than rewriting history.
- **Activity**: `project_activity_log` records file, AI, rollback and project events; `audit_logs` records workspace-level actions.

### Phase 6 — AI gateway & deterministic generation pipeline
- **Model control**: `ai_model_configs` (provider, model id, enabled, allowed plans, max tokens/run, rate/min, system prompt, allowed tools, prices, default). Disabled/forbidden/missing-key models reject with `MODEL_DISABLED`, `MODEL_NOT_AVAILABLE`, `PROVIDER_NOT_CONFIGURED` — no silent fallback.
- **Pipeline** (`runAiEdit`):
  1. Resolve project for org; maintenance check.
  2. Idempotent replay by `(org, idempotencyKey)` returns original messages/files without re-charging.
  3. Resolve model against plan; check `premium_models` for external providers; verify provider key.
  4. Per-model rate limit (Upstash Redis or in-process), `ai_edits` entitlement check.
  5. Build history → compact older turns (`compactMessages`, summary + recent turns) → pre-flight token budget (`assertWithinTokenBudget`) → model prompt with untrusted delimiters (`wrapUntrusted` for files, history, user request).
  6. Provider call: built-in deterministic engine or OpenAI / Anthropic / Google / OpenRouter; output parsed into strict `{ message, operations[] }` via Zod.
  7. Apply operations transactionally via `applyFileOperations` (path policy, immutable versions), sandbox verification; on failure up to 2 repair attempts with verification issues injected.
  8. Persist assistant message, run token/cost, consume one AI edit only when files changed, write usage/audit, update project.
- **Studio UX**: model selector reflects allowed models only; per-run token/cost badge; Good edit / Not quite feedback (`generation_feedback`, unique per user+run, aggregated in admin analytics); file versions with restore.

### Phase 7 — Sandbox runtime, preview proxy, security
- **Provider contract** (`SandboxProvider`): create, syncFiles, build, getPreviewUrl, destroy, health. Implementations: `LocalHtmlSandboxProvider` (static verification, no generated execution in server), `RemoteSandboxProvider` (HTTP contract for E2B/Daytona/Modal), `K8sGvisorSandboxProvider` (interface-compatible second adapter).
- **Security baseline**: generated code runs only client-side in an iframe with `sandbox="allow-scripts allow-forms allow-popups allow-modals"` (no `allow-same-origin`) and preview/hosting responses carry CSP `sandbox ...; connect-src 'none'; form-action 'none'; base-uri 'none'`; compiled command allowlist (`parseAllowedCommand`) and default-deny egress validator (`validateEgressPolicy`, blocks localhost, RFC1918, link-local, metadata hosts) for remote adapters.
- **Preview tokens**: HMAC-SHA256 over `projectId.orgId.exp.userId`, TTL 60–3600s (default 900), verified on `/preview/:projectId`; project must still belong to bound org; tampered params → 401/403.
- **Lifecycle**: `sandboxes` table (33-table RLS model), worker `sandbox-orphan-cleanup` calls `/api/cron/sandbox-cleanup` marking expired handles destroyed and auditing. Remote service must enforce non-root, read-only rootfs, no K8s SA token, single-project workspace, CPU/memory/PID caps and wall-clock TTL.

### Phase 8 — Lovable-style editor
- **Routes**: `/studio/[id]` (existing) and `/projects/[slug]/edit` (canonical) both render `StudioWorkspace`.
- **Panes**: chat (optimistic user message, pending state, typing indicator, errors reload persisted state), preview (desktop/tablet/mobile widths, refresh, signed preview tab), code (file tabs, read-only viewer, changed markers, per-file version history + restore). Mobile tab switcher under 1180px.
- **Publish**: provider choice (local/Vercel), immutable snapshot, deployment history modal with Make live (rollback), build/deploy log details, result modal with copyable URL.

### Phase 9 — Deployment & hosting
- **Pipeline** (`deployProject`): idempotency check, feature flags (`maintenance_mode`, `deployments`), entitlement check (before build), sandbox verification, snapshot, provider deploy, deployment row update, `setCurrentDeployment`, consume `deployments`, usage + audit. Failures update deployment row/logs and usage, leave previous live deployment untouched.
- **Providers**: `LocalHostingProvider` serves `/sites/:projectId` with CSP sandbox (and historical `?d=` snapshots); `VercelProvider` deploys inline static files when `VERCEL_TOKEN` exists. Custom domains consume entitlement, CNAME target configured, DNS verified via `resolveCname` (demo `.local` simulated only in demo mode); editing provider domain binding/SSL is delegated to hosting provider configuration.
- **Rollback**: `POST /api/projects/:id/rollback` promotes any ready deployment after project ownership check; history is never deleted.

### Phase 10 — MCP server
- **Standalone app** `apps/mcp`: Streamable HTTP `POST /mcp`; stateless per-request server + transport (sessionIdGenerator undefined, JSON responses), `/health` includes upstream check; pino logs with requestId; graceful shutdown.
- **Auth** (web gateway `executeMcpTool`): `gl_mcp_*` keys resolved by SHA-256 hash; otherwise Clerk OAuth JWT verified with `@clerk/backend.verifyToken` (signature, issuer, expiry), strict audience match (`MCP_OAUTH_AUDIENCE` default `MCP_PUBLIC_URL`), and organization claim (`org_id` or `o.id`) mapped to workspace. Missing/wrong audience → 401 re-authorize; missing org → 403. Suspended workspace/feature flag denied.
- **Tools**: `getlayers_start` (guide, modes, vocabulary, plan, entitlements, available models, flags, Figma frames), `list_templates`, `create_project_from_template`, `list_projects`, `get_project`, `read_file`, `apply_ai_edit`, `get_preview_url`, `deploy_project`, `list_deployments`, `get_usage`.
- **Controls**: `mcp_access` entitlement, Upstash per-org limits (120/min Pro, 300/min Full Stack), idempotency keys, redacted audit of every call (ok/error/denied) with latency; workspace keys hashed, revocable; preview URLs bound to workspace + user.

### Phase 11 — Admin & user panels
- **Admin routes** (`/admin`, platform-admin guard): overview (KPIs, runtime config, flags), templates, models, orgs (alias organizations), billing + DLQ, analytics, audit (filter + CSV), support, sandboxes (cleanup), providers, flags. Every mutation writes `audit_logs`; admin actions are explicit in responses and logs.
- **User routes** (`/dashboard`): projects, billing, domains, MCP, team, support, settings; aliases projects/templates. Billing meters show all entitlements; payment failure banner; MCP keys/connections/audit; team mirrors Clerk membership; support tickets; settings read-only demo vs Clerk-managed live.

### Phase 12 — Hardening, observability, security, launch
- **Health**: `/health` (version, service, checks), `/health/live` (process), `/health/ready` (DB + Redis deep; 503 on degradation); MCP and worker expose health endpoints. `checkHealth` is shared by status page and load/e2e probes.
- **Observability**: pino JSON correlation, ALS context (`requestId`, `orgId`, `userId`, `projectId`, `route`/`task`); Sentry server/edge/client for web and Node for MCP/worker with PII disabled (`dataCollection` off, `beforeSend` scrub); redaction helper. Status page `/status` reads live checks + `platform_status_components`.
- **Security gates**: `security-invariants.mjs` (env isolation, zero `any`, RLS ENABLE+FORCE), boundary ESLint, destructive SQL gate, CodeQL + `security-review.yml`, Gitleaks, `pnpm audit`. Path traversal, SSRF/egress, prompt injection, webhook replay/signature, MCP audience/scope, entitlement bypass tests and runbooks documented.
- **Resilience**: webhook DLQ + retry worker + admin replay, generation/deploy failure records, idempotency keys, demo fallback forbidden in strict production, load test baseline script/workflow, backup drill workflow, RPO/RTO target (15 min / 2 h).
- **Compliance**: GDPR export/delete endpoints; template policies under `docs/compliance/` (privacy, terms, retention, DPA).

### Phase 13 — Post-launch operations & scale
- **Support**: `support_tickets` table + RLS, user Support UI/API, admin triage UI/API, audit.
- **Feedback & analytics**: Good/Bad feedback per AI run (`generation_feedback`), admin model cost/quality table, template fork/deploy/run analytics, generation feedback list available via store.
- **Status page**: public `/status` + admin-configurable `platform_status_components`; scheduled collector/rollup job names reserved in worker docs/backlog.
- **Scaling path**: second sandbox adapter (`K8sGvisorSandboxProvider`), provider abstractions for hosting, Upstash-backed distributed limits, MCP gateway pattern, DB indexes for tenant scans, RLS pattern unchanged at scale; RUM/status rollup/metrics pipelines documented as post-launch work.

---

## 5. Data model map (public schema, 33 tables)

- **Tenancy & identity**: `organizations`, `profiles`, `organization_members`
- **Billing**: `subscriptions`, `entitlements`, `plan_overrides`, `webhook_events`, `webhook_dlq`
- **Catalog**: `templates`, `template_files`, `template_versions`
- **Projects**: `projects`, `project_files`, `project_file_versions`, `project_activity_log`
- **AI**: `chat_sessions`, `chat_messages`, `ai_model_configs`, `generation_runs`, `generation_feedback`
- **Hosting / runtime**: `deployments`, `custom_domains`, `sandboxes`, `figma_frames`
- **MCP / tools**: `mcp_connections`, `mcp_api_keys`, `mcp_tool_audit`, `saved_looks`
- **Ops / compliance**: `usage_events`, `audit_logs`, `feature_flags`, `support_tickets`, `platform_status_components`

All are created in `0001_init.sql`/`0002_phase2_13_hardening.sql` with RLS ENABLE+FORCE; `0003_rls_reconfigure.sql` tightens policies. Indexes cover tenant/created, project/path, org/status, webhook provider, and hash/audit lookups.

---

## 6. Fail-closed matrix

| Condition | Result |
|---|---|
| Missing/invalid webhook signature (Razorpay, Clerk) | 400/401, no state change; failed events → DLQ |
| Duplicate webhook event id | 200 duplicate, no re-apply |
| Missing entitlement / plan limit reached (incl. concurrent race) | 402 `ENTITLEMENT_REQUIRED`, atomic RPC prevents overrun |
| Disabled / plan-restricted / unconfigured model | 403/402/503 explicit error; no fallback |
| Token context over budget / org budget exceeded | 413/402 before provider call |
| Unsafe file path, zip-slip, symlink, traversal | 400/403 before write/Storage/sandbox |
| Artifact verification failure | 422 `BUILD_FAILED`, no publish; retries bounded |
| Preview token expired/tampered/wrong org | 401/403, no preview content |
| MCP key revoked / Clerk audience mismatch / no org | 401/403 structured error + audit |
| Feature flag off / maintenance / suspended workspace | 403/503 before side effects |
| Missing provider credentials / provider outage | explicit 5xx `PROVIDER_NOT_CONFIGURED` / `PROVIDER_ERROR` |
| Strict production env missing required key | build/start fails at env validation |

---

## 7. Verification gates (must stay green)

```bash
cd platform
pnpm install --frozen-lockfile
node scripts/security-invariants.mjs
node scripts/check-destructive-sql.mjs
pnpm turbo run lint          # 11 tasks, boundary rules, --max-warnings=0
pnpm turbo run check-types   # strict TS, all packages/apps
pnpm turbo run test          # 19 tasks, 70 tests
pnpm turbo run build         # 11 tasks, Next production build (ALLOW_DEMO_MODE=true for demo build)
pnpm --filter @getlayers/web test:e2e   # 7 Playwright smoke tests
pnpm audit --audit-level=high           # 0 known vulnerabilities (zod ^4.6.7, vitest ^5.1.2)
# Launch/CI environment gates:
pnpm --filter @getlayers/db check-rls   # 33 tables ENABLE + FORCE
supabase start && supabase test db      # 8 pgTAP RLS tests
```

## 8. Remaining external sign-off items (not code errors)

- Apply `0001`–`0003` to hosted Supabase, configure Clerk as third-party JWT issuer, and run pgTAP suite against the real stack.
- Configure Clerk production instance (webhooks, MCP OAuth server + `aud`, org roles), Razorpay live/test keys + webhook + plan ids, Upstash, Sentry, Vercel/Fly, and run preview/staging/release workflows.
- Live smoke of E2B/Daytona or Kubernetes + gVisor sandbox service, Vercel deploy, automatic thumbnails, and Cloudflare Pages adapter.
