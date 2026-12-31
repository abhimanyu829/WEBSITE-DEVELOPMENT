# Studio Audit Report (Section 1 inspection)

Generated from the live repository before any Phase 1–10 implementation work.

## 1. Commands executed (Windows equivalents)

- Located Studio/editor files with `rg -l -i "studio|editor" apps/web/src`.
- Searched screenshot copy with `rg -n -i "Studio chat|edits left|model allowed|forma-3|Good edit|Not quite" apps/web/src packages`.
- Enumerated Studio API handlers under `apps/web/src/app/api`.
- Inspected sandbox 404 handling across `apps`, `packages`.
- Inspected chat/edit pipelines, template ingestion, database migrations, model gateway, signed previews, admin model configuration and sandbox adapters.
- Confirmed environment: Python 3.15.0 + pip, Node v24.22.0, pnpm 10.32.1.

## 2. Current architecture findings

- Primary Studio screen is `apps/web/src/app/studio/[id]/page.tsx` rendering `apps/web/src/components/studio/StudioWorkspace.tsx`. It is a three-panel UI: Studio chat, live preview, and right workspace pane. It already matches the screenshot copy (`Studio chat`, `Good edit`, `Not quite`, edits remaining badge, `Preview live`, signed preview button, opaque-origin iframe note, read-only source explorer).
- A secondary editor surface exists at `apps/web/src/app/studio/editor/[projectId]` with `StudioToolbar`, `StudioRightPane`, harness/grant/skills panels.
- Current edit endpoint used by the primary UI: `POST /api/editor/projects/[id]/edit/stream`, backed by `runAiEdit()` in `apps/web/src/lib/services/ai-pipeline.ts` → `runStudioAgentAiEdit()` in `apps/web/src/features/studio/studio-edit-pipeline.ts` → TypeScript `@getlayers/studio-agent`.
- Current canonical storage: `projects`, `project_files`, `project_file_versions`, `chat_sessions`, `chat_messages`, `ai_model_configs`, `generation_runs` and Studio-specific tables `studio_agent_runs`, `studio_edit_attempts`, `studio_verification_results`, `studio_feedback`, `project_code_index`, `project_file_hashes`, `project_sandbox_bindings`, `sandbox_recovery_events`.
- Signed preview: `apps/web/src/lib/preview-token.ts`, `/preview/[projectId]`, `/preview/[projectId]/[...path]`, and `apps/web/src/lib/preview-render.ts` render canonical files in a CSP-sandboxed iframe.
- Sandbox abstraction: `packages/sandbox/src/index.ts` (`LocalHtmlSandboxProvider`, `RemoteSandboxProvider`), `packages/studio-workspace/src/sandbox-binding.ts` + `with-sandbox-recovery.ts`, and admin-managed adapters in `packages/sandbox-adapters` (E2B, Daytona, Modal, self-hosted gVisor).
- Existing 404 text exists in `RemoteSandboxProvider.request()` (`Sandbox service returned 404.`) and in tests as a synthetic provider failure. The existing `withSandboxRecovery` wrapper already translates recovered provider 404s to friendly errors; the new Python engine must use the same guarantee and never expose raw provider 404 text.
- Template ingestion: admin upload `POST /api/templates` → `createVerifiedTemplate()` in `apps/web/src/lib/services/templates.ts` → `extractZipTemplate()` / `ingestGitHubRepo()` in `apps/web/src/lib/services/archive.ts`; immutable snapshots exist via `template_snapshots`/`ensureLatestTemplateSnapshot`. No semantic embedding index exists yet.
- Admin model registry: `apps/web/src/app/admin/models/page.tsx` + `AdminModels.tsx` manage `ai_model_configs`; custom providers live in `custom_model_providers` with OpenAI-compatible runtime. No Python LiteLLM gateway/profile table exists yet.
- No `services/studio-engine` directory exists yet → MISSING — requires build.
- No `studio_template_versions`, `studio_template_files`, `studio_code_chunks`, `studio_symbols`, `studio_dependency_edges`, `studio_workspaces`, `studio_sandbox_bindings`, `studio_memories`, `studio_tool_calls`, `studio_llm_profiles`, `studio_llm_usage_events` tables exist yet (note: existing `studio_agent_runs`, `studio_feedback`, `sandbox_recovery_events` already exist under earlier phases and must not be dropped or replaced).
- No `/api/studio/chat`, `/api/studio/agent/task`, `/api/studio/workspace/*`, `/api/studio/files/*`, `/api/studio/preview/*`, `/api/studio/terminal/*` BFF proxy or `/api/v1/*` Python API exists yet.

## 3. Inventory decisions

| File / Area | Purpose | Keep / Remove / Upgrade | Rationale |
|---|---|---|---|
| `apps/web/src/components/studio/StudioWorkspace.tsx` | Primary three-panel Studio UI | **Keep + surgical upgrade** | Preserve screenshot pixel layout; add mode indicator/dropdown, engine SSE handling, quota/recovery/verification wiring only. Do not restyle. |
| `apps/web/src/components/studio/StudioToolbar.tsx`, `StudioRightPane.tsx`, `StudioPreviewPane.tsx` and other secondary panels | Secondary editor surface | **Keep** | Existing functionality and tests must remain; new BFF additive. |
| `apps/web/src/app/api/editor/projects/[id]/edit/stream/route.ts` | Current primary edit stream | **Keep** | Existing tests and fallback compatibility depend on it. Primary UI will migrate to new BFF while route remains. |
| `apps/web/src/lib/services/ai-pipeline.ts` + `features/studio/studio-edit-pipeline.ts` | Existing TypeScript edit engine | **Keep as documented emergency bridge** | Zero-regression requirement and local/demo operation when `STUDIO_ENGINE_URL` is unset; new engine becomes primary when configured. |
| `apps/web/src/lib/services/templates.ts` | Admin template ingestion | **Keep + one-line indexing callback** | Additive best-effort callback to new Python indexing endpoint; existing ZIP/Git ingestion preserved. |
| `apps/web/src/app/admin/models/*`, model API routes | Admin model registry | **Keep + additive LiteLLM profile sync hook** | Preserve admin allowlist and existing models; callback syncs `studio_llm_profiles` when engine configured. |
| `packages/sandbox` / `packages/studio-workspace` / `packages/sandbox-adapters` | Existing sandbox + recovery | **Keep** | New Python sandbox providers mirror contract; no removal. |
| Preview token/routes/render | Signed opaque-origin preview | **Keep** | New Python preview session endpoint returns existing signed preview URLs via BFF. |
| `packages/db/supabase/migrations/4710–4736` | Existing Studio/editor/email schema | **Keep immutable** | Add new migration `4737_studio_engine.sql` in both migration trees; existing `studio_agent_runs` gains additive nullable columns only. |
| `docs/studio-*` deliverables | New documentation | **Build** | Required by Sections 1/18/19. |
| `services/studio-engine/` | New Python FastAPI engine | **Build completely** | Missing — the core deliverable of Phases 1–10. |
| `apps/web/src/app/api/studio/*` | New thin BFF proxy | **Build additively** | Only new proxy routes and small helper modules; no changes to auth/admin allowlist/email/billing/deployment/connector/security/marketing code. |
| Billing, invoicing, subscriptions, payments, auth, admin allowlist, email/OTP, deployments/domains/DNS/Cloudflare, connectors/MCP, security operations, public/marketing pages, referrals/coupons/wallet | Forbidden platform areas | **Do not modify** | Hard scope constraint. |

## 4. Gaps to close

1. Python Studio Engine service (FastAPI, SQLAlchemy, ingestion/tree-sitter/embeddings, hybrid retrieval, LiteLLM gateway/profiles, mode classifier/orchestrator, LangGraph agent + tools + verification + repair, sandbox binding/recovery, 4-tier memory, observability/security).
2. Additive schema for template versions/files/chunks/symbols/dependency edges/workspaces/sandbox bindings/memories/tool calls/LLM profiles/usage events, with forced RLS.
3. Thin Next.js BFF routes with JWT, auth, ownership, entitlement/quota enforcement and SSE forwarding.
4. Primary Studio UI wiring for mode control, streaming stages, verification badges, recovery notices, quota, without visual restyling.
5. Admin template/model hooks (one-line callbacks).
6. Unit/integration/security/e2e tests and required evidence/ledger/architecture/API/deployment/limitations docs.

## 5. External dependencies / honest limitations before implementation

- Live LLM providers require real API keys; tests/engine support a deterministic local model profile when none are configured.
- Live container providers (E2B/Daytona/Modal/gVisor) require credentials/hosts; local isolated workspace sandbox runs tests without them.
- Real PostgreSQL + pgvector/Docker may not be available in this Windows workspace; Python tests use SQLite/aiosqlite with the same logical schema, while mirrored Postgres migration is provided for deployment.
- Playwright browser/Chromium may not be installed; pixel/DOM verification uses Playwright when available and a deterministic local renderer/DOM analyzer fallback for tests, labelled truthfully in verification output.
