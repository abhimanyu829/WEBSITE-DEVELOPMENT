# Autonomous Agent Harness — Persistent Implementation Ledger

Updated: 2026-12-29
Audit: `platform/docs/agent-harness-audit.md`
Evidence: `platform/docs/agent-harness-evidence.json`

Legend: **Verified** = implemented and covered by automated tests/checks run in this repo; **Implemented (live infra unverified)** = real code + local/injected tests exist, live external service not exercised; **Partially implemented** = explicit limitation noted.

| Phase / requirement | Implementation | Verification evidence | Status |
| --- | --- | --- | --- |
| Phase 0 audit, baseline inspection, gap report | `platform/docs/agent-harness-audit.md`, this ledger | Repository inspection + baseline/targeted/full checks | Verified |
| Phase 1 harness core: run manager, durable state, event streaming, tool protocol, registry/router, state engine | `apps/web/src/features/harness/{types.ts,service.ts,registry.ts,deterministic-model.ts,configured-model.ts}`, migration `4721_agent_harness.sql` (+ mirror) | `agent-harness.test.ts` (8 tests), `agent-harness-routes.test.ts` (3 tests); run states/events/tool calls persisted; SSE reconnect stream test; pause/resume/cancel/crash-resume tests | Verified |
| Phase 2 workspace & security foundation: per-user workspace materialization, ownership, path/symlink/secret restrictions, locks, approvals, output/argument redaction | `harness/workspace.ts`, `harness/local-runtime.ts`, existing `editor-platform/access.ts` + `locks.ts` (extended with exclusive lock reuse policy), migration tables/policies | Filesystem traversal/secret/plan-mode tests; concurrent run lock conflict test; approval approve/reject tests; cross-user/cross-project/cross-org route tests; security invariants + RLS gates | Verified |
| Phase 3 real tool ecosystem: 20 filesystem tools, terminal execution/process management, git, package manager, diagnostics/checkpoints | `harness/tools/filesystem.ts`, `harness/tools/runtime.ts`, `harness/local-runtime.ts`; fixed previous simulated terminal success in `packages/studio-agent/src/tools/executor.ts` | Harness filesystem test; real node/npm/git/node:test/diagnostics/timeout tests; studio-agent 15/15 tests still green | Verified (local runtime; remote sandbox provider unverified) |
| Phase 4 repository intelligence | Reuses prior `studio-code-intel` AST/index + `editor-platform/knowledge.ts`; harness `workspace_search_symbols`, `workspace_file_outline`, memory context injection | Existing code-intel 4/4; harness symbol/outline tests; knowledge refresh in memory context | Verified |
| Phase 5 browser & preview tools: dev server lifecycle, HTTP readiness, real Chromium interaction, screenshot artifacts, console/network diagnostics, responsive verification, origin allowlist | `harness/devserver.ts`, `harness/browser.ts`, `harness/tools/environment.ts` (tool id `browser_*`, `dev_server_*`); preview health/refresh tools reuse `editor-platform/preview.ts` | Real Playwright test against local Node server: start+ready, open, inspect DOM, fill, select, click, wait for real DOM update, PNG screenshot signature, responsive check, blocked external request, invalid selectors, close, stop; other path/URL SSRF/navigation rejections | Verified (Chrome/Edge runtime required; external sites blocked by design) |
| Phase 6 full-stack/backend/database tools | Backend/API creation via existing deterministic planner + configured adapter mapping; DB tools in `harness/tools/runtime.ts` + `resetWorkspaceDatabase` in `editor-platform/database.ts`; migration/query tests | Harness API route creation test; isolated SQLite migration/list/query/describe/validation tests; destructive SQL block; prior editor full-stack/DB tests still pass | Verified (workspace SQLite; live external DB unverified) |
| Phase 7 autonomous planning/repair/verification | `harness/service.ts` loop: analyze/plan, tool execution, bounded repair loop, artifact/manifest + package script auto-verification, requirement ledger write, honest terminal states; `harness/requirements` integration | Harness edit/inspect/API tests; plan-mode refusal → FAILED with no file change; auto verification and requirement ledger assertions; repair budget logic exercised by failure paths in configured/local tests | Verified |
| Phase 8 subagents & MCP/external integrations | `harness/subagents.ts` (7 roles, restricted tool allowlists, permission inheritance, persisted tasks, run events), `harness_spawn_subagent` tool; MCP tools `mcp_list_connections`/`mcp_call` with ownership/approval/vault/redaction/audit; existing connector/skill gateway preserved | Subagent tool-denial & write-scope tests; subagent route test; MCP tools registered in catalog; existing MCP/connector/gateway tests in full web suite; live external MCP server not exercised | Implemented (live external MCP/connector server unverified) |
| Phase 9 memory & recovery: layered memory, compaction, persistent run, resume, crash consistency | `harness/memory.ts` (project/history/preference/active context, redaction, pruning), event/message persistence, `compactHarnessHistory`, `waitForHarnessRun`, resume from persisted EXECUTING state, approval/tool-call idempotency | Memory secret redaction/user isolation/context test; pause/resume test; cancel-while-waiting test; crash-resume test; approval rejection/approval tests; route tests | Verified |
| Phase 10 editor UX integration | `apps/web/src/components/studio/StudioHarnessPanel.tsx`, wired into `StudioRightPane.tsx` and `StudioWorkspace.tsx` Harness tab; live SSE fetch, run history, activity/tool list, requirements, approval UI, pause/resume/cancel/retry/mode/engine controls; existing chat/preview/files preserved | Web typecheck + lint + production build + route/SSE tests; UI browser E2E not run in this environment | Verified (compile/route; visual E2E unverified) |
| Phase 11 performance/hardening/observability | Bounded loop limits, timeouts, output caps, tool duration metrics, run duration metric in `editor_performance_metrics`, redacted logs/events, rate-limited routes, security gates, migration mirror | Full web suite, package suites, 41-package check-types/lint, security invariants, RLS gate (306 tables), destructive SQL gate, migration mirror 74/74 | Verified |
| Phase 12 final production verification | Evidence JSON + final report | See evidence file for exact commands/results/limitations | Verified |

## Master report checklist locations
1. Existing architecture: `agent-harness-audit.md` §1.
2. Original capabilities: audit §1/§2.
3. Harness architecture: `harness/service.ts`, `types.ts`, `registry.ts`, audit §2.
4. Filesystem tools: `harness/tools/filesystem.ts` + harness test.
5. Terminal/process management: `harness/local-runtime.ts`, `harness/tools/runtime.ts` (`terminal_*`) + terminal test.
6. Git/package manager: `harness/tools/runtime.ts` (`git_*`, `package_*`) + git/package tests.
7. Browser/preview: `harness/devserver.ts`, `harness/browser.ts`, `harness/tools/environment.ts` + real browser test.
8. Database integration: `harness/tools/runtime.ts` (`database_*`), `editor-platform/database.ts`, migration `4721` + DB tool tests.
9. Tool registry/gateway: `harness/registry.ts`, `packages/tool-gateway/src/index.ts` preserved.
10. Model orchestration: `harness/deterministic-model.ts`, `harness/configured-model.ts`, existing `packages/ai`, `packages/agent-runtime/src/model-gateway/task-routing.ts`, `apps/web/src/features/agent/model.ts`.
11. Loop/state: `harness/service.ts`, `4721_agent_harness.sql`; tests.
12. Memory/context: `harness/memory.ts`, `editor-platform/knowledge.ts`; tests.
13. Subagents: `harness/subagents.ts`, `harness_spawn_subagent`; tests.
14. Permissions/approvals: `harness/registry.ts`, `harness/service.ts` approval gating, `editor-platform/locks.ts`, UI approval panel; tests.
15. Sandbox/tenant isolation: `harness/workspace.ts`, `editor-platform/access.ts`, `packages/sandbox`, `packages/studio-workspace`, migration RLS; tests/gates.
16. Security controls: audit §2 + security gate outputs in evidence.
17. Migrations: `supabase/migrations/4721_agent_harness.sql`, `packages/db/supabase/migrations/4721_agent_harness.sql` (mirrored; plus prior 4720).
18. APIs: `/api/editor/projects/[id]/harness/{runs,runs/stream,runs/[runId],runs/[runId]/{stream,events,cancel,pause,resume,approve},memory,subagents,processes,processes/[processId]/terminate,dev-servers/[serverId]}` and `/api/editor/tools/harness`.
19. UI: `StudioHarnessPanel.tsx`, `StudioRightPane.tsx`, `StudioWorkspace.tsx`.
20–22. Tests/demos: `agent-harness.test.ts`, `agent-harness-routes.test.ts`, evidence JSON.
23. Performance: bounded runtime metrics (`harness.run.duration`), measured test durations recorded honestly (no fabricated benchmarks).
24. Limitations: audit §3 + evidence.
25. External dependencies: remote sandbox/terminal runtime, Chrome/Edge/Playwright browser binary, Clerk, Supabase/Postgres, `CONNECTOR_VAULT_KEY`, external model/provider and MCP credentials.
26. Remaining unverified: live external LLM tool-calling via configured adapter, live remote sandbox, live external DB/MCP, browser UI visual E2E.
