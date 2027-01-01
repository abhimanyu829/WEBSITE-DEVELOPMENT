# Gate 2 — Pro Editor Microservice Blueprint

This document is the operator and architecture guide for the additive Gate 2
Pro Editor integration between the abhibhi-web control plane and the DeerFlow
engine (`editor.abhibhideveloper.tech`). It does not alter Gate 1 Studio agent
logic, Admin Panel TOTP, billing, or the existing DeerFlow harness.

## 1. Topology and access model

```text
abhibhi-web Studio
  └─ POST /api/studio/gate2/launch (Clerk + org + project ownership)
       └─ 302 https://editor.abhibhideveloper.tech/api/auth/handoff?t=<JWT 60s>

Cloudflare Tunnel ──► 127.0.0.1:2026 (nginx — the ONLY published port)
                         ├─ /api/*, /health ──► gateway:8001 (internal only)
                         └─ /*               ──► frontend:3000 (internal only)
```

* The gateway and frontend are compose `expose` only. Nothing but nginx is
  reachable from the host or the internet.
* Gate 2 mode (`GATE2_ENABLED=1` on DeerFlow, `GATE2_ENABLED=true` on
  abhibhi-web) makes the engine **cookie-only**:
  * `/api/*` without a valid pinned `__abhibhi_gate2_session` cookie → `404`
    JSON (`AUTH_SESSION_INVALID` / `AUTH_SESSION_EXPIRED`). Legacy
    `access_token`, PAT, internal-token and auth-disabled paths never apply.
  * Page requests without a valid cookie → `302` to `GATE2_SITE_URL`
    (default `https://abhibhiwebservices.abhibhideveloper.tech`).
  * The only unauthenticated routes are `/health`, `/docs`, `/redoc`,
    `/openapi.json`, `GET /api/auth/handoff` (JWT-gated) and
    `POST /api/internal/gate2/config-invalidate` (HMAC-gated).
* The frontend `src/proxy.ts` page guard and SSR `/api/v1/auth/me` cookie
  forwarding mirror the gateway policy (defense in depth); the gateway remains
  authoritative.

## 2. Handoff flow

1. A signed-in user opens a Studio project (Pro/Enterprise plan, member of the
   owning organization, non-suspended, project not archived) and clicks
   **Pro Editor** (`Gate2LaunchButton.tsx`).
2. `POST /api/studio/gate2/launch` enforces strict auth, rate-limits
   (30/min/user), verifies project ownership via `requireEditorProject`,
   checks plan/feature flags/quotas, ensures an `editor_workspaces` row exists,
   and mints a single-use HS256 JWT:
   `iss=abhibhi-web`, `aud=deerflow-gate2`, `sub=userId`, `org_id`,
   `project_id`, `thread_id`, `jti`, `iat`, `exp=iat+60s` (maximum TTL 60s).
   It records `gate2.launch.minted` in `gate2_audit_logs` and returns
   `{ editorUrl, projectId, threadId, expiresInSeconds }` with `no-store`
   headers. The plaintext token is never logged or persisted.
3. The browser navigates to
   `https://editor.abhibhideveloper.tech/api/auth/handoff?t=<JWT>`.
4. DeerFlow verifies the JWT signature (current or `*_PREVIOUS` secret),
   audience, issuer, claims and lifetime, then calls the signed S2S endpoint
   `POST /api/internal/gate2/consume-jti`. The control plane atomically burns
   `jti` in `gate2_jti_burns`, inserts a `gate2_sessions` row
   (`token_hash = sha256(jti)`), and returns the pinned identity. Replay →
   `401 AUTH_JTI_ALREADY_CONSUMED`; expiry → `401 AUTH_JWT_EXPIRED`.
5. DeerFlow fetches the runtime policy via `POST /api/internal/gate2/config`,
   exports the owned project snapshot via
   `POST /api/internal/gate2/workspace/export`, imports it into a
   per-tuple workspace, registers the synthetic identity, and mints the
   pinned session cookie `__abhibhi_gate2_session`
   (`HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age<=7200`).
6. DeerFlow redirects `302` to `/workspace/chats/<threadId>` after stripping
   the one-time token and deleting any legacy `access_token` cookie.

## 3. Security model

### Fail-closed rules

| Condition | Result |
|---|---|
| `GATE2_ENABLED` off / missing | Gate 2 surface disabled; legacy behavior unchanged |
| Env `GATE2_KILL_SWITCH` or DB flag `gate2_kill_switch` | `503 KILL_SWITCH` |
| DB flag `gate2_enabled=false` | `503 GATE2_DISABLED` |
| Weak/missing secret (<32 bytes) | Handoff/session/S2S cannot verify → denied |
| Non-paid plan (`pro` / `enterprise` only) | `403 PLAN_NOT_ELIGIBLE` |
| Project not owned / cross-user / cross-project | `403 PROJECT_NOT_OWNED` |
| Replayed `jti` | `401 AUTH_JTI_ALREADY_CONSUMED` |
| JWT expired / TTL > 60s | `401 AUTH_JWT_EXPIRED` / `AUTH_JWT_INVALID` |
| Unknown protocol version | `426 PROTOCOL_VERSION_UNSUPPORTED` |
| Timestamp outside ±300s | `401 AUTH_HMAC_CLOCK_SKEW` |
| Bad HMAC signature | `401 AUTH_HMAC_INVALID` |
| Model disabled/unknown or no default | `403 MODEL_DISALLOWED` (no fallback) |
| Daily request/token quota exceeded | `429 QUOTA_EXCEEDED` |
| Path traversal/sensitive file on sync | `400 VALIDATION_ERROR` (`PATH_DENIED`) |

### Synthetic least-privilege identity

Gate 2 sessions never reuse a control-plane user ID inside DeerFlow. The
gateway derives a deterministic UUIDv5 from
`(userId, orgId, projectId, threadId)`, creates an in-memory
`User(system_role="user", disabled=False)` with a synthetic
`@gate2.abhibhideveloper.tech` email, stamps `auth_source="session"` and the
pinned claims, and binds per-user workspace paths. Guessing another
project/thread yields a different synthetic identity and workspace.

### Isolation and secret hygiene

* Workspace paths are derived from the pinned tuple
  `(userId, orgId, projectId, threadId)`; import replaces the workspace root
  contents, deleting stale files/symlinks.
* Export only reads control-plane `project_files` owned by the project. Admin
  `templates` / `template_files` are never exported; `.env*`, `.git`, key
  material, credentials, hidden files, traversal paths, symlinks, duplicate
  paths and oversized/too-many files are rejected or skipped per the path
  policy in `gate2-handoff.ts` and `security.py`.
* `.env` values, plaintext JWTs, cookies, HMAC/JWT secrets, provider API keys
  and recovery codes are never logged. Structured errors carry codes only.
* All internal S2S requests carry
  `X-Abhibhi-Protocol-Version: 1`, `X-Abhibhi-Timestamp`, and
  `X-Abhibhi-Signature = hex(HMAC-SHA256(secret, "${ts}.${rawBody}"))`,
  compared timing-safely. Rotation accepts `*_PREVIOUS` fallback.
* Secret rotation: set the new current value and move the outgoing value to
  `*_PREVIOUS` on **both** sides, roll both, then clear `*_PREVIOUS` after the
  max window (7200s sessions).

### Rate limiting and quotas

* Launch route: 30 requests / 60s / user.
* Config policy carries `quotas.dailyRequestsPerUser` (default 250) and
  `quotas.dailyTokensPerUser` (default 500,000). The control plane sums today's
  UTC `gate2_usage_events` before launch and rejects with `429 QUOTA_EXCEEDED`.
* Usage metering is asynchronous and idempotent by `requestId` (DeerFlow run
  ID). The emitter uses a bounded queue with retry for transient errors only;
  permanent errors are dropped. It never blocks the agent loop and adds no
  extra LLM hops. Contract: `POST /api/internal/gate2/usage`.

## 4. Internal API contracts (abhibhi-web)

All routes live under `/api/internal/gate2/*`, bypass Clerk via a narrow
`proxy.ts` bypass, and self-authenticate in `gate2-internal.ts` (raw body
≤ 2 MiB → protocol/timestamp/HMAC verification → zod parse → handler).
Success responses are `{ "data": ... }`; failures use the standard
`{ "error": { code, message } }` envelope.

| Route | Purpose | Response `data` |
|---|---|---|
| `POST /api/studio/gate2/launch` | Clerk-authenticated launch | `{ editorUrl, projectId, threadId, expiresInSeconds }` |
| `POST /api/internal/gate2/consume-jti` | Burn `jti`, create session | `{ consumed, userId, orgId, projectId, threadId, sessionExpiresAt }` |
| `POST /api/internal/gate2/config` | Runtime policy + project metadata | `{ config, project }` |
| `POST /api/internal/gate2/workspace/export` | Owned project snapshot | `{ project, files: [{ path, content, version }], exportedAt }` |
| `POST /api/internal/gate2/workspace/sync` | Delta apply from editor | `{ applied: [{ path, op }], appliedCount, syncedAt }` |
| `POST /api/internal/gate2/usage` | Idempotent usage meter | `{ recorded, idempotent, requestId, id? }` |
| `POST /api/internal/gate2/publish` | Publish request (idempotent) | `{ deploymentId, projectId, status, url, idempotent, requestId }` |

Runtime config shape:

```json
{
  "issuedAt": "…", "expiresAt": "…",
  "cacheTtlSeconds": 60, "sessionTtlSeconds": 7200,
  "plan": "pro", "defaultModel": "…",
  "models": [{ "id": "…", "provider": "…", "modelId": "…", "displayName": "…",
               "maxTokensPerRun": 0, "rateLimitPerMinute": 0, "isDefault": true }],
  "quotas": { "dailyRequestsPerUser": 250, "dailyTokensPerUser": 500000 },
  "features": { "publishEnabled": true, "assetsEnabled": true,
                "databaseEnabled": true, "versionsEnabled": true,
                "composerEnabled": true, "harnessReadOnly": true }
}
```

## 5. DeerFlow engine integration

* `backend/app/gateway/abhibhi/`:
  * `config.py` — env parsing, fail-closed secret lists, bounds.
  * `security.py` — handoff/session JWT, HMAC, synthetic identity, path
    policy, cookie helpers, `Gate2Error`.
  * `client.py` — signed `httpx` S2S client mapping structured errors.
  * `model_sync.py` — runtime config cache (TTL 60s + push invalidation),
    model allowlist, no-fallback resolution.
  * `usage_emitter.py` — async usage queue/retry + `enqueue_run_usage`.
  * `workspace_sync.py` — per-tuple workspace, sanitized import, delta sync,
    file listing.
* `backend/app/gateway/routers/abhibhi_gate.py` — handoff route,
  config-invalidate route, and session-gated `/api/gate2/*` wrappers:
  `status`, `publish`, `workspace/files`, `workspace/export`,
  `workspace/sync`, `preview`, `assets`, `database`, `versions`, `composer`,
  `harness`.
* Minimal hooks:
  * `auth_middleware.py` — Gate 2 cookie-only branch, public surface
    allowlist, 404/302 + kill switch.
  * `app.py` — router include, usage emitter start/stop, cache invalidation.
  * `routers/models.py` — filtered model list, `MODEL_DISALLOWED` on detail /
    resolve.
  * `services.py` — Gate 2 model resolution before legacy validation; rewrites
    requested/default/subagent model with no silent fallback.
  * `deps.py` — completion hook enqueues usage + schedules workspace delta
    sync (best effort).
* Untouched protected areas: harness core, extension-api, `skills/public/**`,
  channels, `csrf_middleware.py`, `secret_masking.py`,
  `test_harness_boundary.py`.
* Frontend additions: `src/proxy.ts` page guard, Gate 2 cookie forwarding in
  `core/auth/server.ts`, workspace layout redirect to site, and thin
  `components/workspace/abhibhi/*` wrappers (Preview, Publish, Assets,
  Database, Versions, Composer, read-only Harness) mounted additively through
  `workspace-header.tsx`. Existing sidebar navigation/streaming is unchanged.
* Deployment bundle: `deploy/abhibhi/{docker-compose.yaml,nginx.conf,.env.example,README.md}`.

## 6. Data model and retention

Migration `4740_gate2.sql` (byte-identical in both migration directories)
adds four tables, all with RLS **ENABLE + FORCE** and service-role-only
grants:

* `gate2_jti_burns` — primary key `jti`, expiry; prevents handoff replay.
* `gate2_sessions` — `token_hash = sha256(jti)`, pinned identity, TTL.
* `gate2_usage_events` — idempotent usage rows keyed by `(request_id)`.
* `gate2_audit_logs` — launch/consume/publish/config audit trail.

No existing table/RLS is altered.

## 7. Environment variables

abhibhi-web (`platform/.env.example`):

| Variable | Purpose |
|---|---|
| `GATE2_ENABLED` | `true` to enable launch route and outbound notifications |
| `GATE2_KILL_SWITCH` | `true` denies launches with `KILL_SWITCH` |
| `GATE2_HANDOFF_JWT_SECRET` / `_PREVIOUS` | ≥32-byte handoff/session signing secret(s) |
| `GATE2_S2S_HMAC_SECRET` / `_PREVIOUS` | ≥32-byte S2S HMAC secret(s), distinct from JWT secret |
| `GATE2_EDITOR_URL` | Editor origin (default `https://editor.abhibhideveloper.tech`) |
| `GATE2_SITE_URL` | Public site URL |
| `GATE2_INTERNAL_TIMEOUT_MS` | S2S timeout, 500–30000 ms |
| `GATE2_SESSION_TTL_SECONDS` | 300–7200 |
| `GATE2_DAILY_REQUESTS_PER_USER` / `GATE2_DAILY_TOKENS_PER_USER` | Quotas |

DeerFlow (`deploy/abhibhi/.env.example`): `GATE2_ENABLED`,
`GATE2_KILL_SWITCH`, `GATE2_HANDOFF_JWT_SECRET(_PREVIOUS)`,
`GATE2_S2S_HMAC_SECRET(_PREVIOUS)`, `GATE2_CONTROL_PLANE_URL`,
`GATE2_SITE_URL`, `GATE2_SESSION_TTL_SECONDS`,
`GATE2_CONFIG_CACHE_TTL_SECONDS` (5–60), `GATE2_INTERNAL_TIMEOUT_SECONDS`
(0.5–10), `PORT` (loopback nginx port, default 2026).

Admin Panel saves to models, feature flags and feature config call
`notifyGate2ConfigInvalidate()` asynchronously (fire-and-forget, timeout
clamped 500–2500 ms) so runtime policy invalidates well within 5 seconds.
The request carries the constant CSRF cookie/header pair `gate2-s2s` to reach
the route past DeerFlow's CSRF middleware; authenticity is the HMAC signature.

## 8. Deployment

1. Apply migration `4740_gate2.sql` to Supabase (both copies are identical).
2. Set the Gate 2 environment variables on abhibhi-web (Vercel) and in
   `deploy/abhibhi/.env`; use distinct ≥32-byte random secrets on both sides.
3. Build and start the bundle:
   `docker compose -f deploy/abhibhi/docker-compose.yaml --env-file deploy/abhibhi/.env up -d --build`.
4. Point the Cloudflare Tunnel for `editor.abhibhideveloper.tech` at
   `http://127.0.0.1:2026`.
5. Verify: unauthenticated `GET https://editor.abhibhideveloper.tech/api/threads`
   returns `404` JSON and `/` returns `302` to the site; clicking Pro Editor
   launches the editor and lands on `/workspace/chats/<threadId>`.

## 9. Verification and residual live checks

Local verification evidence is recorded in `gate2-pro-editor-evidence.json`.
Fully live E2E checks (items 1–6 in the blueprint: direct-access bypass,
replay, workspace isolation, cross-project IDOR, admin control/invalidation,
full handoff round-trip) require real Supabase, Clerk, Cloudflare Tunnel and
paired secrets; those live checks remain **not run locally** and are tracked
honestly in the evidence file. The same behaviors are covered at unit/route
level by `gate2-handoff.test.ts`, `gate2-routes.test.ts`, and
`backend/tests/test_abhibhi_gate2.py`.
