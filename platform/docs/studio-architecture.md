# Studio Engine Architecture (Phases 53-60)

## 1. System overview

The Studio engine is an additive Python service (`platform/services/studio-engine`) behind a thin Next.js BFF (`/api/studio/*`). The existing Studio UI stays in `apps/web/src/components/studio/StudioWorkspace.tsx`; the existing TypeScript edit pipeline remains intact as the documented emergency bridge whenever `STUDIO_ENGINE_URL` or `STUDIO_ENGINE_JWT_SECRET` is unset.

```text
Browser (StudioWorkspace.tsx)
  |  SSE  POST /api/studio/chat  { projectId, prompt, mode, lockedMode, modelConfigId, idempotencyKey }
  v
Next.js BFF
  |-- auth + project ownership (requireAuthContext, requireEditorProject)
  |-- maintenance / idempotency / model policy checks
  |-- ai_edits quota reserve (build/debug/test/terminal or likely edit)
  |-- canonical project files (minus sensitive paths)
  |-- HS256 service JWT (org_id, user_id, project_id, session_id, is_admin)
  v
Python FastAPI Studio engine (/api/v1)
  |-- mode classifier + orchestrator
  |-- hybrid retrieval (dense + BM25 + symbols + graph + path + rerank)
  |-- LangGraph agent (route -> read-only | plan -> tools -> observe -> verify -> repair -> commit -> finalize)
  |-- sandbox binding manager (auto-recovery on 404/expired)
  |-- LiteLLM gateway + deterministic local profiles
  |-- 4-tier memory (global, template, workspace, conversation)
  |-- observability (JSON logs, Prometheus, traces, audit events)
  v
SQLite (local/test) or PostgreSQL + pgvector (production migration 4737_studio_engine.sql)
```

On completion the BFF fetches only changed files over the server-to-server channel (`GET /api/v1/files/{project_id}/{path}`), applies them to the existing canonical store with `applyFileOperations` (version history preserved), persists chat/run/studio run/audit/usage rows, and streams a sanitized `result` event to the browser. Raw project source is never returned in the SSE stream or result payload.

## 2. Components

### 2.1 Python service layout

- `config.py`: environment settings (`STUDIO_ENGINE_*`).
- `db/`: async SQLAlchemy models/session (SQLite+aiosqlite by default; Postgres+asyncpg supported).
- `security/`: path policy, secret redaction, prompt-injection guard, command allowlist, SSRF/egress policy.
- `ingestion/`: secure ZIP processor, language/framework detectors, tree-sitter parser with regex/Python-AST fallback, dependency graph, semantic chunker, 1536-dim local hash embedder, template indexer + incremental workspace reindexer.
- `retrieval/`: dense search, BM25, symbol lookup, graph traversal, path matching, reranker, RRF hybrid retrieval and token-budgeted context bundles.
- `llm/`: default profiles (`chat`, `coding`, `reasoning`, `fast`, `classifier`, `embedding`, `rerank`), profile router, health checks, LiteLLM gateway with deterministic local fallback when provider keys are absent.
- `modes/`: heuristic + context mode classifier, transition rules and per-mode tool allowlists, orchestrator.
- `agent/`: LangGraph state graph with checkpoints/cancellation, deterministic planner, strict tool registry/schema parser, verification pipeline (build/tests/DOM/pixel/click/console/no-op), critic/debugger repair loop, task persistence.
- `sandbox/`: provider interface, local isolated workspace provider, HTTP remote adapter and provider stubs, binding manager with auto-recovery and recovery events.
- `workspace/`: canonical file store and git-backed workspace store (standard `git` CLI with hard timeouts; hash revision fallback when git is unavailable).
- `memory/`: global/template/workspace/conversation tiers with write-after-commit.
- `observability/`: JSON logging with redaction, Prometheus registry/metrics, in-process trace spans, audit helper.
- `api/`: FastAPI routes, JWT dependency, SSE generator.

### 2.2 BFF layout

- `apps/web/src/features/studio/engine-client.ts`: config detection, HS256 JWT signing, timeout-aware fetch, SSE parsing/encoding, admin profile/template hooks.
- `apps/web/src/app/api/studio/chat/route.ts`: primary chat/edit BFF; auth, ownership, quota, engine proxy, commit-to-canonical-store, persistence, sanitized SSE, fallback bridge.
- Additional thin routes: `/api/studio/chat/cancel`, `/api/studio/health`, `/api/studio/workspace/[id]/*`, `/api/studio/files/[id]`, `/api/studio/preview/[id]/*`, `/api/studio/terminal/[id]/*`.
- UI additions in `StudioWorkspace.tsx`: persisted mode selector, live mode/stage indicator, engine SSE event handling, mode badge, quota reconciliation. Existing layout/copy preserved.

## 3. Request lifecycle

1. UI sends `POST /api/studio/chat` with the selected mode (Auto or locked mode) and an idempotency key.
2. BFF authenticates, verifies workspace ownership, checks maintenance/idempotency/model access and reserves an `ai_edits` entitlement for edit-intent requests (402 when exhausted). Read-only/introductory auto chat does not consume quota.
3. BFF loads canonical files (excluding `.env`, keys, credentials), signs a short-lived service JWT bound to org/user/project/session, and opens the engine SSE stream.
4. Engine classifies intent; chat/explain/review enter the read-only node with an empty tool allowlist and never write files. Build/debug/test/terminal enter the LangGraph edit loop.
5. Engine retrieves relevant context, plans, executes allowlisted tools, verifies, repairs up to the configured retry limit, and commits only after verification passes (unless cancelled).
6. BFF forwards stage/tool/token/verification/security events live, captures the final result, fetches changed file contents server-side, commits through `applyFileOperations`, adjusts quota (refund on failure/read-only), persists messages/runs/audit/usage, and emits the final sanitized `result` + `done` events.
7. UI refreshes files/preview and reconciles remaining edits.

## 4. Data model (migration 4737_studio_engine.sql)

New tables (mirrored in both migration trees, forced RLS, admin + tenant policies, grants):
`studio_template_versions`, `studio_template_files`, `studio_workspaces`, `studio_workspace_files`, `studio_code_chunks`, `studio_symbols`, `studio_dependency_edges`, `studio_sandbox_bindings`, `studio_sandbox_recovery_events`, `studio_tool_calls`, `studio_memories`, `studio_llm_profiles`, `studio_llm_usage_events`, `studio_agent_checkpoints`.

Existing `studio_agent_runs` is extended additively with nullable/defaulted columns (`workspace_id`, `conversation_id`, `user_message_id`, `mode`, `mode_confidence`, `intent_signals`, `model_profile`, `token_input`, `token_output`, `cost_usd`, `error_code`). No existing Phase 1-60 tables are dropped or rewritten.

## 5. Reliability and security

- Sandbox binding manager marks dead bindings, destroys/recreates, resyncs canonical files, records recovery events and retries the operation; raw provider 404 text is never surfaced to the UI.
- Cancellation is checked before commit; uncommitted changes are discarded and quota is refunded by the BFF.
- Tool registry enforces mode allowlists, exact patch matching, read-before-write, approval for deletion, size limits, path traversal/symlink/secret blocks, command allowlists and SSRF egress rules.
- Logs/tool payloads/errors pass through secret redaction; repository content is wrapped as untrusted data and scanned for prompt injection.
- BFF and engine both enforce project/org boundaries; engine service JWTs are HS256, short-lived and project-bound.

## 6. Compatibility

- Existing `/api/editor/projects/[id]/edit/stream` and TypeScript pipeline remain unchanged.
- When the Python engine is unconfigured, `/api/studio/chat` delegates to the existing TypeScript stream and returns its response unchanged.
- Existing Studio routes (`/api/studio/projects/*`, `/api/studio/connectors/*`, etc.) and secondary editor surfaces are untouched.
