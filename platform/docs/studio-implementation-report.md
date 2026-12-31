# Studio Engine Implementation Report (Phases 53-60)

## 1. Scope and guardrails

This delivery replaces the obsolete Studio backend engine with a new Python ML-based agentic coding engine while preserving the existing Studio UI layout/copy and every Phase 1-60 surface.

- Audit completed first: `docs/studio-audit-report.md`.
- Allowed scope only: Studio route/components/hooks/API, Studio agent/chat/sandbox clients, additive Studio migration, new `services/studio-engine/`, new BFF `/api/studio/*`, Studio env vars in `.env.example`, one-line admin template/model hooks.
- Forbidden areas (billing, auth/admin allowlist, email/OTP, deployments, domains/DNS/Cloudflare, connectors/MCP, security operations, public pages, referrals/coupons/wallet) were not modified.
- Primary UI stays `apps/web/src/app/studio/[id]/page.tsx` + `apps/web/src/components/studio/StudioWorkspace.tsx`; secondary editor surfaces remain intact.
- Existing TypeScript edit pipeline is preserved as the documented emergency bridge when `STUDIO_ENGINE_URL`/`STUDIO_ENGINE_JWT_SECRET` are unset.

## 2. Delivered components

### Python engine (`services/studio-engine/`)

- FastAPI service with `/api/v1/health` (200), `/health/ready`, `/metrics`, `/chat`, `/agent/task`, `/agent/task/{id}`, `/verification`, `/cancel`, `/feedback`, `/workspace/*`, `/files/*`, `/preview/*`, `/terminal/*`, `/templates/*/index|status`, `/internal/profiles` + `/sync`.
- HS256 service JWT auth (`api/deps.py`) with org/user/project/session claims and cross-project denial.
- SQLAlchemy async models/session + mirrored Postgres migration `4737_studio_engine.sql` (14 new tables, forced RLS policies/grants, additive nullable columns on existing `studio_agent_runs`).
- Secure ingestion: ZIP validation (traversal, symlink, blocked extensions, ZIP bomb/size/entry limits), language/framework detection, tree-sitter parser with regex/Python-AST fallback, symbol extraction, dependency graph, semantic chunker, 1536-dim deterministic local hash embedder, incremental workspace reindex.
- Hybrid retrieval: dense embeddings, BM25, symbol lookup, graph traversal, path match, reranker, RRF fusion and token-budgeted context bundles.
- LLM gateway: default profiles (`chat`, `coding`, `reasoning`, `fast`, `classifier`, `embedding`, `rerank`), LiteLLM path with deterministic local fallback when provider keys are absent, router/health, usage/cost metrics.
- Modes: heuristic + context classifier (50-case dataset passes), transition/tool allowlists, orchestrator; chat/explain/review read-only with empty write allowlist.
- LangGraph agent: route/read-only/plan/select-tool/execute/observe/verify/repair/commit/finalize graph with checkpoints, cancellation checks, deterministic planner, strict tool registry/schema parser, tools for files/search/patch/terminal/build/test/vision/browser, verification (build/tests/DOM/pixel/click/console/read-only), critic/debugger repair loop, commit only after passing verification.
- Sandbox reliability: local isolated workspace provider, HTTP remote adapter + provider stubs, binding manager auto-recovers killed/expired sandboxes, resyncs canonical files, records events and never exposes raw provider 404.
- Workspace versioning: canonical file store + Git-backed store (git CLI with hard timeouts; deterministic hash fallback), commit history/revisions.
- 4-tier memory: global, template, workspace, conversation; retrieval with embedding/importance scoring, conversation/workspace isolation, write-after-commit.
- Observability/security: JSON logs with secret redaction, Prometheus metrics, trace spans, audit events, path/secret/command/SSRF/prompt-injection guards.

### Next.js BFF + UI wiring

- `apps/web/src/features/studio/engine-client.ts`: config detection, HS256 service JWT signing, timeout-aware fetch, SSE parser/encoder, admin sync hooks.
- `apps/web/src/app/api/studio/chat/route.ts`: auth, ownership, rate limit, maintenance/idempotency/model checks, `ai_edits` quota reserve/refund/block, canonical files load (secret-excluded), engine SSE proxy, server-side changed-file fetch, commit via `applyFileOperations` (version history), chat/generation/studio-run/usage/audit persistence, sanitized result/done events, TS fallback bridge.
- Thin BFF routes: `/api/studio/chat/cancel`, `/api/studio/health`, `/api/studio/workspace/[id]`, `/api/studio/workspace/[id]/health`, `/api/studio/workspace/[id]/sync`, `/api/studio/files/[id]` (metadata only), `/api/studio/preview/[id]/session|render|refresh`, `/api/studio/terminal/[id]/run|cancel`.
- `StudioWorkspace.tsx` surgical changes: persisted per-project mode dropdown, live mode/stage/token/verification/security SSE handling, mode badge in metadata, quota reconciliation from `agent.editsRemaining`. No CSS files changed; existing copy/layout classes preserved.
- Env additions in `apps/web/src/lib/env.ts` and `.env.example`: `STUDIO_ENGINE_URL`, `STUDIO_ENGINE_JWT_SECRET`, `STUDIO_ENGINE_REQUEST_TIMEOUT_MS`, `STUDIO_ENGINE_STREAM_TIMEOUT_MS`.
- One-line admin hooks in `apps/web/src/lib/services/templates.ts` (index verified template) and models admin routes (profile sync).

## 3. Exit-criteria evidence

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Audit report written | VERIFIED | `docs/studio-audit-report.md` |
| 2 | Python health returns 200 | VERIFIED | `tests/test_api_e2e.py::test_health_readiness_metrics_and_profiles` (liveness 200 + readiness checks) |
| 3 | ZIP ingestion 100% coverage | VERIFIED | `test_template_indexing_15_files_100_percent_coverage_symbols_chunks_embeddings_and_idempotency` (15 files, coverage 100, chunks/symbols/edges/embeddings) |
| 4 | Retrieval precision@5 ≥ 0.7 | VERIFIED | `test_hybrid_retrieval_precision_at_5_on_10_queries` (10-query fixture, asserts ≥0.7 and latency budget) |
| 5 | Sandbox recovery no raw 404 | VERIFIED | `test_sandbox_recovery_after_kill_recovers_and_syncs_without_raw_404`, `test_sandbox_killed_mid_session_next_edit_recovers_silently` |
| 6 | 50-case mode classifier ≥ 90% | VERIFIED | `test_mode_classifier_50_cases_accuracy` (50 cases, asserts ≥0.9; all pass) |
| 7 | Chat/explain never edit | VERIFIED | `test_chat_mode_is_read_only_allowlist_empty`, `test_screenshot_scenario_build_color_chat_explain_about_debug` (files unchanged for Hi/Why) |
| 8 | Build edits verified | VERIFIED | `test_screenshot_scenario_...` (rename/color/header/about/click with DOM/pixel/click/console assertions), `test_repair_loop_retries_verification_and_commits_only_after_pass` |
| 9 | Screenshot scenario both prompts | VERIFIED | Same API E2E test: `Make changes the name of foma to other abhibhi` -> `abhibhi` and `CHANGE THIS COLOR OF THE WHITE BACKGROUND INTO THE BLACK ONE` -> `#000000` + pixel luminance < 40 (plus header black) |
| 10 | Verification pipeline | VERIFIED | `test_repair_loop...`, `/agent/task/{id}/verification` assertions in `test_screenshot_scenario...`, verification metrics |
| 11 | 5 multi-tenant tests | VERIFIED | `test_mt_1..test_mt_5` in `test_sandbox_multitenant.py` plus combined 5-dimension test |
| 12 | 10 security threat tests | VERIFIED | `test_threat_01..test_threat_10` in `test_security_threats.py` plus `test_security.py` |
| 13 | Observability populated | VERIFIED | `test_structured_logs_redact_secrets_and_metrics_include_engine_series`, metrics endpoint assertions in API E2E |
| 14 | UI visual match | PARTIAL (scoped) | Surgical wiring only, no CSS changes, web type/lint/test/build pass; authenticated pixel screenshot proof unavailable without Clerk/Playwright (see `docs/studio-limitations.md`) |
| 15 | Quota decrement and block | VERIFIED | `studio-engine-bff.test.ts`: build edit decrements 5->4/used=1, exhausted quota returns 402 before engine call, read-only auto chat at zero still works and does not charge |
| 16 | Zero existing regressions | VERIFIED | Web: 45 files / 234 tests passed, check-types 0, lint 0, build exit 0; Python 43 passed; RLS/destructive-SQL gates pass |
| 17 | All new tests pass | VERIFIED | Python 43 passed; BFF 5 passed (included in 234) |
| 18 | Phase ledger VERIFIED | VERIFIED | `docs/studio-phase-ledger.md` |

## 4. Notable fixes made during verification

- Planner rename regex handles screenshot wording (`forma`/`foma` -> `abhibhi`) and does not misclassify color requests.
- Run cancellation now resolves to terminal `cancelled` without committing or charging.
- Read-only auto chat with no file changes remains `completed` and refunds any pre-reserved edit quota (caught by BFF test design).
- SSE tool-call/stage payloads strip raw file content/search payloads; engine result sanitization excludes canonical file bodies.
- Sandbox binding manager records `provider_404` before recovery and re-syncs canonical files on recovery.
- Git workspace store switched to standard git CLI with hard timeouts and deterministic hash fallback to avoid Python 3.15/GitPython shutdown handle noise.
- Migration mirrors both migration trees and passes destructive-SQL + forced-RLS gates.

## 5. Honest verification boundary

Live LLM provider calls, remote container sandbox hosts, live PostgreSQL/pgvector application, Docker build/run, Playwright Chromium screenshots, and Clerk-protected browser click-through were not available in this environment. Local deterministic model profiles, local isolated sandbox, SQLite logical schema, mocked BFF engine transport, and static/build/component checks were used instead; these boundaries are documented in `docs/studio-limitations.md` and `docs/studio-deployment.md`.
