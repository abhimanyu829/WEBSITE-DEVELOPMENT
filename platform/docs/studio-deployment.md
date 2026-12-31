# Studio Engine Deployment Guide

## 1. Prerequisites

- Node 24+, pnpm 10 (via `corepack pnpm` if not on PATH), Python 3.11+ (verified on 3.15.0 locally).
- PostgreSQL 15+ with `pgvector` extension for production engine storage (local/test defaults to SQLite+aiosqlite).
- Optional: Docker, container sandbox provider credentials (E2B/Daytona/Modal/gVisor/HTTP adapter), live LLM provider API keys, Playwright/Chromium for browser pixel capture.

## 2. Environment variables

Web/BFF (`.env.example`):

| Variable | Purpose |
|---|---|
| `STUDIO_ENGINE_URL` | Base URL of FastAPI service, e.g. `http://studio-engine:8100` |
| `STUDIO_ENGINE_JWT_SECRET` | Shared HS256 secret; must match engine setting; 32+ random bytes recommended |
| `STUDIO_ENGINE_REQUEST_TIMEOUT_MS` | JSON request timeout (default 60000) |
| `STUDIO_ENGINE_STREAM_TIMEOUT_MS` | SSE task timeout (default 300000) |

Engine (`STUDIO_ENGINE_` prefix):

| Variable | Default | Notes |
|---|---|---|
| `STUDIO_ENGINE_ENVIRONMENT` | `development` | Set `production` in deployed environments |
| `STUDIO_ENGINE_DATABASE_URL` | `sqlite+aiosqlite:///./.data/studio-engine.db` | Production: `postgresql+asyncpg://...` |
| `STUDIO_ENGINE_AUTO_CREATE_TABLES` | `true` | Prefer migrations in production (`false`) |
| `STUDIO_ENGINE_STORAGE_DIR` | `./.data/studio-engine-storage` | Git workspace repos / local sandbox root |
| `STUDIO_ENGINE_JWT_SECRET` | dev placeholder | Must equal web `STUDIO_ENGINE_JWT_SECRET` |
| `STUDIO_ENGINE_JWT_TTL_SECONDS` | `300` | Short-lived service tokens |
| `STUDIO_ENGINE_SANDBOX_PROVIDER` | `local` | `local` or configured HTTP provider (`STUDIO_ENGINE_SANDBOX_PROVIDER_URL/TOKEN`) |
| `STUDIO_ENGINE_ALLOW_PLAYWRIGHT` | `false` | Enable Playwright capture when Chromium is installed |
| `STUDIO_ENGINE_CORS_ORIGINS` | `http://localhost:3000` | Browser origins (BFF is server-to-server) |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, etc. | unset | Referenced by profile `api_key_env_var`; absent keys use deterministic local fallback |
| `STUDIO_ENGINE_CHAT_API_KEY`, `STUDIO_ENGINE_CODING_API_KEY`, ... | unset | Optional per-profile key env vars |

If `STUDIO_ENGINE_URL` or `STUDIO_ENGINE_JWT_SECRET` is missing in the web app, the BFF safely uses the existing TypeScript emergency bridge. No engine calls are attempted.

## 3. Database migrations

Additive migration: `packages/db/supabase/migrations/4737_studio_engine.sql` and mirrored `supabase/migrations/4737_studio_engine.sql`.

- Enables `vector` extension in `extensions` schema (Postgres with pgvector).
- Creates the 14 new `studio_*` tables with indexes, forced RLS (ENABLE + FORCE), platform-admin and tenant policies, and grants (`authenticated` select; `service_role` full).
- Adds nullable/defaulted additive columns to existing `studio_agent_runs`.
- Never drops or rewrites Phase 1-60 tables.

Gates verified locally:

```powershell
cd platform
node packages/db/scripts/check-rls.mjs
node scripts/check-destructive-sql.mjs
```

Apply with the existing Supabase migration process in deployment. For the Python service using PostgreSQL, set `STUDIO_ENGINE_AUTO_CREATE_TABLES=false` and apply the SQL migration (or generated Alembic baseline) before starting.

## 4. Running the Python service

```powershell
cd platform/services/studio-engine
python -m pip install -e .
$env:STUDIO_ENGINE_DATABASE_URL="sqlite+aiosqlite:///./.data/studio-engine.db"
$env:STUDIO_ENGINE_STORAGE_DIR="./.data/studio-engine-storage"
$env:STUDIO_ENGINE_JWT_SECRET="<same shared secret>"
uvicorn studio_engine.main:app --host 0.0.0.0 --port 8100
```

Docker:

```powershell
docker build -t studio-engine ./platform/services/studio-engine
docker run --rm -p 8100:8100 `
  -e STUDIO_ENGINE_ENVIRONMENT=production `
  -e STUDIO_ENGINE_JWT_SECRET="<shared secret>" `
  -e STUDIO_ENGINE_DATABASE_URL="postgresql+asyncpg://..." `
  studio-engine
```

Health probes:

- Liveness: `GET http://studio-engine:8100/api/v1/health` -> 200 `{status:"ok"}`
- Readiness: `GET http://studio-engine:8100/api/v1/health/ready` -> 200 when DB ready (503 otherwise)
- Metrics: `GET http://studio-engine:8100/api/v1/metrics`

## 5. Wiring the web app

```env
STUDIO_ENGINE_URL=http://localhost:8100
STUDIO_ENGINE_JWT_SECRET=<same shared secret>
STUDIO_ENGINE_REQUEST_TIMEOUT_MS=60000
STUDIO_ENGINE_STREAM_TIMEOUT_MS=300000
```

The primary Studio UI at `/studio/[id]` uses `POST /api/studio/chat` automatically. No other route rewiring is required. Existing `/api/editor/projects/[id]/edit/stream` stays available for compatibility.

## 6. Admin hooks

- Template ingestion (`apps/web/src/lib/services/templates.ts`) best-effort calls `indexTemplateInStudioEngine` after verified creation/reverification. Failure is non-blocking; existing template flow is unchanged.
- Model admin (`POST /api/admin/models`, `PATCH /api/admin/models/[id]`) best-effort calls `syncStudioEngineModel`, mapping the registry model to the engine `coding` profile. Existing admin auth/allowlist/billing behavior is untouched.

## 7. Production checklist

1. Generate independent high-entropy `STUDIO_ENGINE_JWT_SECRET` shared only between web and engine.
2. Use PostgreSQL + pgvector and apply migration 4737 before directing traffic; keep `AUTO_CREATE_TABLES=false`.
3. Configure a real sandbox provider and verify `/health/ready` sandbox status is `ok`; do not rely on local provider in multi-tenant production.
4. Set LLM provider keys only in the engine environment and verify `/api/v1/internal/profiles` health; otherwise deterministic local profiles are used honestly.
5. Configure a preview host/reverse proxy path for `/api/studio/preview/[id]/render` if iframes must be same-origin with the app (CSP sandbox remains enforced).
6. Monitor Prometheus metrics (`studio_agent_task_duration_seconds`, `studio_llm_tokens_total`, `studio_retrieval_duration_seconds`, `studio_verification_checks_total`, `studio_sandbox_recovery_total`, `studio_edit_quota_denied_total`) and audit logs (`studio.audit`).
7. Keep `STUDIO_SANDBOX_AUTORECOVERY=true` for the fallback bridge.
8. Run the verification commands in `docs/studio-test-evidence.md` before release.

## 8. Rollback

Unset `STUDIO_ENGINE_URL` (or secret) in the web deployment to immediately fall back to the existing TypeScript stream with no schema rollback required. The additive migration and engine service can remain deployed inert or be removed separately.
