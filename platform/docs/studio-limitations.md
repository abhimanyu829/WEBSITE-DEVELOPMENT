# Studio Engine Limitations and External Dependencies

This report distinguishes what was implemented and verified locally from what requires external credentials or infrastructure.

## 1. Verified locally (no external credentials)

- Python FastAPI engine health/readiness, SQLite/aiosqlite persistence and local isolated sandbox.
- Secure ZIP ingestion (path traversal, symlink, extension, ZIP bomb, size limits) and 100% coverage indexing on a 15-file fixture with symbols/chunks/dependency edges.
- Hybrid retrieval precision@5 ≥ 0.7 on the 10-query fixture, token budget enforcement and 1536-dim deterministic embeddings.
- 50-case mode classifier ≥ 90% accuracy, mode locking/context boost, read-only chat/explain/review allowlists.
- Deterministic LangGraph agent flows for rename/color/header/about/click/chat/explain/debug including verification, repair loop retry, cancellation before commit, and sanitized SSE events.
- Sandbox kill/recovery with no raw provider 404 surfaced.
- 5 explicit multi-tenant isolation tests + 10 explicit security threat tests, plus combined isolation coverage.
- BFF auth/ownership/quota/commit/SSE/JWT/fallback tests.
- RLS gate (all public tables have ENABLE+FORCE) and destructive-SQL gate, migration mirrored in both trees.

## 2. External credentials/infrastructure not available in this workspace

| Area | Status | What was used instead | What remains to validate in a credentialled environment |
|---|---|---|---|
| Live LLM providers (OpenAI/Anthropic/Groq/Gemini/LiteLLM) | Not verified live | Deterministic local profiles (`chat`, `coding`, `reasoning`, `fast`, `classifier`, `embedding`, `rerank`); LiteLLM gateway code path installed | Real provider latency/usage/cost, tool-call JSON fidelity, streaming from provider, rate limits |
| Container sandbox providers (E2B/Daytona/Modal/gVisor/HTTP) | Not verified live | `LocalWorkspaceSandboxProvider` isolated filesystem sandbox + HTTP adapter contract | Remote create/sync/exec/destroy, provider-specific auth, real 404 recovery against a remote host |
| PostgreSQL + pgvector + asyncpg | Migration provided; not applied to a live Postgres here | SQLite+aiosqlite logical schema; static SQL/RLS/mirror gates | Applying `4737_studio_engine.sql`, vector index behavior (`ivfflat`), RLS policies under real Supabase roles, asyncpg queries |
| Playwright/Chromium browser capture | Disabled/optional (`STUDIO_ENGINE_ALLOW_PLAYWRIGHT=false`) | Deterministic local HTML/DOM analyzer, CSS/luminance pixel checks, click/console simulation | Real browser screenshots, browser click/DOM execution, font/layout rendering |
| Clerk-protected `/studio` browser click-through | Not available without Clerk keys | Component/static inspection, TypeScript checks, Vitest BFF tests, production build | Authenticated visual screenshot comparison in a real browser session |
| Docker build of `services/studio-engine` | Dockerfile provided; not built here (Docker not verified available) | Direct Python runtime tests | Build image, container healthcheck, network policy, Postgres connectivity |

## 3. UI visual-match statement

`apps/web/src/components/studio/StudioWorkspace.tsx` preserves the existing three-panel layout, copy, spacing classes and design tokens. Only surgical additions were made: a persisted mode dropdown in the existing composer bar, a live mode/stage prefix in the existing sending bubble, a mode badge in the existing verification metadata row, and engine SSE event handling. No CSS files were changed. A pixel-perfect screenshot proof was **not** produced in this environment because no authenticated browser/Playwright screenshot run was available; this must be verified in a Clerk-enabled browser environment before claiming screenshot pixel equality.

## 4. Behavioral notes

- `chat`, `explain` and `review` are enforced read-only by the engine (empty tool allowlist / read-only graph node) and never decrement edit quota.
- Build/debug/test/terminal edits reserve one `ai_edits` entitlement; read-only/no-op/failed/cancelled runs are refunded. If quota is exhausted, BFF returns HTTP 402 `ENTITLEMENT_REQUIRED` before calling the engine.
- When the Python engine is unconfigured, `/api/studio/chat` delegates to the existing TypeScript edit stream unchanged. Locked modes are not forwarded through the emergency bridge (it retains its existing behavior).
- Git workspace history uses the standard `git` CLI with hard timeouts and a deterministic hash fallback rather than long-lived GitPython process handles, avoiding Python 3.15 Windows shutdown leaks while preserving real Git revisions when git is installed.
- Prompt-injection and secret scanning are heuristic/defense-in-depth controls, not a substitute for sandbox/network isolation and provider-side safety controls.
- Migration 4737 was validated statically (RLS/destructive/mirror/logical SQLite tests), not against a live Postgres instance in this workspace.
