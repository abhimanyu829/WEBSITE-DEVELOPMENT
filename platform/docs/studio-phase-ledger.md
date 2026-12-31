# Studio Engine Phase Ledger (Phases 53-60)

All phases below are implemented in the allowed scope and verified with the listed local evidence. External-credential subchecks are explicitly scoped in `docs/studio-limitations.md`.

| Phase | Scope | Status | Evidence |
|---|---|---|---|
| 53 | Audit, decisions, scaffold new `services/studio-engine/` FastAPI service, config, health/readiness, env wiring | VERIFIED | `docs/studio-audit-report.md`; `services/studio-engine/src/studio_engine/main.py`, `config.py`; `test_health_readiness_metrics_and_profiles` (health 200); env vars in `.env.example`/`lib/env.ts` |
| 54 | Additive schema + secure ZIP ingestion/indexing: template versions/files/chunks/symbols/dependency edges/workspaces, tree-sitter + fallback parsers, chunker, embeddings, incremental reindex, forced RLS migration | VERIFIED | `migration 4737_studio_engine.sql` (mirrored, RLS/destructive gates); `ingestion/*`; `test_template_indexing_15_files_100_percent_coverage...`, `test_tree_sitter...`, `test_workspace_provision_sync_git_and_incremental_index`, ZIP security tests |
| 55 | Hybrid retrieval and context bundles: dense + BM25 + symbols + graph + path + rerank + RRF + token budget | VERIFIED | `retrieval/*`; `test_hybrid_retrieval_precision_at_5_on_10_queries`, `test_embedding_large_project_batching_and_retrieval_budget` |
| 56 | LLM gateway, default/router profiles, health, usage/cost tracking, LiteLLM integration with deterministic local fallback; admin profile sync hook | VERIFIED (local deterministic + gateway code; live provider keys pending per limitations) | `llm/*`; health readiness profiles assertion; `test_structured_logs...metrics`; `engine-client.syncStudioEngineModel` + admin model hook |
| 57 | Mode classifier/orchestrator, transitions, read-only enforcement, SSE chat/task endpoints, secret redaction/security guards | VERIFIED | `modes/*`; `test_mode_classifier_50_cases_accuracy`, `test_mode_locking_and_context_boost`, `test_chat_mode_is_read_only_allowlist_empty`; `test_security.py`, `test_security_threats.py` (10 threats) |
| 58 | LangGraph agent graph, strict tools, planner, verification pipeline (build/tests/DOM/pixel/click/console), critic/debugger repair loop, checkpoints/cancellation, task persistence | VERIFIED | `agent/*`; `test_screenshot_scenario_build_color_chat_explain_about_debug`, `test_repair_loop_retries_verification_and_commits_only_after_pass`, `test_cancellation_prevents_commit_and_leaves_files_unchanged`, `test_tool...`/`test_small_model_json...` |
| 59 | Sandbox binding lifecycle/auto-recovery, local isolated sandbox + HTTP remote adapter, workspace Git versioning, 4-tier memory + write-after-commit, observability | VERIFIED (local provider; remote host pending per limitations) | `sandbox/*`, `workspace/*`, `memory/*`, `observability/*`; sandbox kill/recovery tests, `test_mt_1..5`, `test_memory_four_tiers_are_built_written_after_commit_and_scoped`, observability test |
| 60 | BFF `/api/studio/*` routes (JWT, auth/ownership, quota decrement/block, commit-to-canonical-store, SSE, preview/terminal/workspace/files proxies), TS fallback bridge, surgical Studio UI wiring, admin template/model hooks, full tests/docs | VERIFIED (UI wiring/build/static; authenticated pixel screenshot proof pending per limitations) | `engine-client.ts`, `app/api/studio/*`, `StudioWorkspace.tsx`; `studio-engine-bff.test.ts` (5 tests); web 45 files/234 tests, check-types, lint, build; admin hooks in `templates.ts` and models routes; docs deliverables |

## Ledger notes

- No Phase 1-52 or email control-plane files were removed or rewritten; existing Studio routes and TypeScript edit pipeline remain available.
- Forbidden platform areas were not modified.
- `docs/studio-limitations.md` records the exact external credentials/infrastructure needed for live LLM, remote sandbox, live Postgres/pgvector, Docker, Playwright screenshots, and Clerk browser click-through validation.
