# Autonomous Agent Harness Upgrade — Phase 0 Audit & Architecture Report

Date: 2026-12-29
Scope: upgrade the AI engineering capability inside the existing editor. Existing admin, dashboard, auth, marketplace, publishing, billing, pricing, payment and prior editor/security functionality were preserved. Changes are additive or targeted extensions to existing services.

## 1. Existing architecture inspected

### Editor surfaces
- Primary Studio UI: `/studio/[id]` -> `apps/web/src/components/studio/StudioWorkspace.tsx`.
  - Left AI chat panel calls `/api/projects/[id]/chat` (and the previous turn's SSE stream `/api/editor/projects/[id]/edit/stream`) -> `runAiEdit` -> `runStudioAgentAiEdit`.
  - Center live preview iframe (opaque origin) with signed preview URL support.
  - Right panel already extended with Source, History, Tasks, Assets, Knowledge, Database and Versions tabs (previous turn's upgrade); a new **Harness** tab was added.
- Secondary editor workspace: `/studio/editor/[projectId]` with Phase 25–35 panels and `/api/editor/*` endpoints.

### Existing agent/runtime stack before this upgrade
- `packages/studio-agent`: tool protocol (`small-model-protocol.ts`), tool executor (`tools/executor.ts`), deterministic planner, verifier, bounded edit loop. Tools covered list/read/grep/outline/write patch/write file/run terminal/build/screenshot/inspect DOM/browser goto/run tests/console errors/build logs. However:
  - `run_terminal` returned a simulated success exit code when no terminal runner was configured (violates no-fake-execution rule). Fixed to fail closed with `TERMINAL_NOT_CONFIGURED`.
  - No rename/move/delete/compare/diff/changed-files/metadata/directory tools.
  - No git/package-manager/dev-server/browser-interaction/database/subagent tools in one harness loop.
  - Browser/DOM helpers were deterministic static analyzers, not real browser interaction.
- `packages/agent-runtime`: 26-step orchestrator and state machine, task classifier, project context resolver, task model routing/capability/fallback, privacy policy enforcement, output sanitizer. Existing `/api/editor/agent/tasks` executes a single plan/tool call batch through changesets with approval and validation.
- `packages/agent-graph`: graph runtime, checkpoints, interrupts/HITL policy, subagent registry routing (graph tool executor injection).
- `packages/agent-registry`: 14 specialist agent definitions and version snapshots.
- `packages/tool-gateway`: MCP/connector/skill gateway with grants, schema validation, intent/exfiltration checks, output redaction and audit.
- `packages/agent-terminal`: structured executable+args terminal broker, profiles, policy layers, egress allowlist/private-address blocking, command policy, redaction. Real runner requires `AGENT_TERMINAL_RUNNER_URL/TOKEN` or a serving Phase 43 sandbox adapter.
- `apps/web/src/features/terminal/terminal.ts`: terminal request lifecycle, approvals, persistence.
- `packages/sandbox` + `packages/studio-workspace`: local-html validation sandbox and remote/k8s-gvisor sandbox adapters, persisted bindings, recovery, heartbeat and expiry cleanup.
- `packages/preview-stream` + `apps/web/src/features/preview`: remote streamed preview session lifecycle; signed opaque-origin preview route.
- `apps/web/src/features/editor-platform/*`: from the prior upgrade: per-user workspace ownership, immutable template snapshots, AST/knowledge index, requirement ledger, checkpoints/rollback, workspace locks/cancellation, isolated SQLite workspace database, encrypted external DB connections, preview health, assets, read-only source explorer.
- Persistence: Supabase Postgres migrations mirrored in `supabase/migrations/` and `packages/db/supabase/migrations/`; `BaseStore` with local JSON fallback for dev/test.

### Baseline verification
- Prior turn's gates were green: web 38 files/184 tests, DB 20/20, studio packages green, 41/41 typecheck/lint, security invariants/RLS/destructive SQL green. Full web test was rerun during this work and exposed suite-level timing issues in the new harness tests; timeouts were raised and browser shutdown made bounded.

## 2. Gap analysis against the master prompt

| Requirement | Existing state | Gap addressed in this upgrade |
| --- | --- | --- |
| Full filesystem toolset | Only create/write/patch/list/read/grep/outline | Added list directory, read range, search files/text/symbols, patch, replace, create directory, rename, move, delete, metadata, compare, version diff, changed files — all canonical-DB backed, path-validated, versioned and secret-filtered. |
| Real terminal execution | Studio tool simulated success without runner; broker existed for structured requests | Added real local workspace runtime with no shell, executable allowlist, workspace-scoped cwd, sanitized env, timeout/abort tree kill, process DB records, output redaction and real stdout/stderr capture; added sequence execution, list processes, terminate, get output. Local host runtime is disabled in production unless explicitly allowed; remote runtime required in production. |
| Git | None in editor agent | Added real `git` tools in a per-user workspace repo: status, diff, diff file, log, show, branch list/create/switch, add, commit, stash, stash pop, restore, merge, checkpoint; blocks remote/network git and path override flags; baseline commit on first use; destructive restore requires approval. |
| Package manager | None | Added inspect (manifest/manager/scripts/deps), install, add, remove, run script; package-name validation, checkpoint before dependency changes, real package-manager execution (Windows `.cmd` shims resolved safely), no publish/login. |
| Tool registry/framework | Scattered tool lists | Added centralized registry with unique ID/name/description, Zod input schemas, category, risk, readOnly/idempotent/timeout/approval policy, schema validation, mode/tool allowlist enforcement, argument summarization/redaction and timeouts. |
| Browser automation & visual verification | Static DOM/screenshot helpers only | Added real Playwright Chromium tools: open/navigate, inspect DOM, click, fill, select, submit, wait, viewport, PNG screenshot artifacts, console errors, network failures with origin allowlist route blocking, responsive overflow verification, close. Real interaction tested against a local Node server with system Chrome. |
| Dev server/preview lifecycle | Remote preview only | Added workspace dev server start/list/logs/stop/restart with HTTP readiness polling (no fixed-sleep readiness), port discovery, process cleanup, persisted lifecycle rows and redacted logs; browser allowlist derives only from ready workspace dev servers. |
| Database development | Workspace SQLite migrations/query APIs from prior turn | Added harness tools for list schemas/tables, describe table, list indexes, read schema, read query, validate migration, apply dev migration, migration status, inspect connection, reset isolated test DB (approval-gated), list connections. |
| Autonomous loop & planning | One-shot plan batch in legacy orchestrator | Added durable multi-turn harness run manager: analyze/plan → tool calls → results → replan/repair loop, bounded turns/tool calls/time/repair attempts/subagents, real events, final verification gate, honest COMPLETED / PARTIALLY_COMPLETED / FAILED / CANCELLED states. |
| Requirement ledger & honest completion | Requirement helpers existed but not wired into agent loop | Harness records requirements, auto-verifies artifact/manifest and package scripts, writes ledger, returns FAILED/PARTIALLY_COMPLETED when requirements are unverified instead of claiming completion. |
| State persistence, streaming, cancellation, pause/resume, crash recovery | Streamed events only for prior edit pipeline | Added `agent_harness_runs/events/tool_calls/approvals/subagents/processes/dev_servers/browser_sessions` tables with forced RLS, durable state/messages/plan/pending approvals, SSE event stream with sequence/replay, pause/resume/cancel, approval resume and crash-resume from persisted state. |
| Approvals & permission modes | Changeset/terminal approvals existed; no unified harness modes | Added Plan/read-only, Workspace auto, Advanced workspace modes; destructive/external/DB reset/MCP/browser-sensitive actions pause for explicit per-operation approval bound to run/toolCallId with expiry; rejection recorded. |
| Memory layers | Project knowledge only | Added active run context (messages), project knowledge injection, bounded development history memory, and user preference memory with credential redaction, isolation and retention pruning. |
| Subagents | Registry + graph role routing existed, no unified harness execution | Added bounded specialist runner (repository_explorer, frontend/backend/database/testing engineers, security/code reviewers) with role tool allowlists, permission inheritance (never above parent), max tools, persisted results, and tool integration. |
| MCP/connectors | Gateway/tasks supported MCP/connectors/skills | Added harness MCP list/call tools with connection ownership, active/authorized checks, credential vault usage, explicit approval, redacted output and audit; existing connector/skill gateway preserved and reused by configured model adapter path. |
| Model orchestration | Existing provider abstraction, task routing, privacy policy, fallback, custom providers in `invokeAgentModel` | Added `HarnessModelAdapter` interface, built-in deterministic harness model, and configured-provider adapter routed through existing `invokeAgentModel` (task classification, model routes, privacy, fallback/custom providers), with one bounded retry on model failure. |
| Observability | Logs/events/status partial | Added ordered harness events, tool records with duration/status/error/output metadata, run usage, run duration metric in `editor_performance_metrics`, and audit/memory records without secrets. |
| Security | Prior hardening | Added path traversal/sensitive path blocks, symlink rejection, command allowlist/no-shell/sanitized env/output redaction, workspace-scoped browser origins/SSRF block, SQL safety, MCP ownership, RLS on all new tables, ciphertext protections unchanged; all new APIs rate limited + owner scoped. |
| UI integration | Right panel existed | Added integrated Harness tab in the existing Studio right pane with prompt/mode/engine controls, live SSE activity, plan/requirement ledger, tool activity, approval approve/reject, pause/resume/cancel/retry, changed files and run history. |

## 3. Honest boundaries
- The default built-in harness model is deterministic and plans tool calls from objective/history; it is not an LLM. External LLM tool-calling is available through the configured-provider adapter (existing provider routing) but was not verified against a live external LLM endpoint in this environment.
- Local host command execution is a real Node child-process runtime scoped to the workspace directory, disabled by default in production (`HARNESS_ALLOW_LOCAL_RUNTIME=true` required) because true OS/container isolation is provided by remote sandbox adapters; remote sandbox/terminal providers were not live-verified here.
- Playwright automation was tested with real system Chrome/Edge on Windows against a local workspace dev server. Browser binaries are an external runtime dependency in other environments.
- External MCP servers/external databases/Clerk multi-user browser sessions were not live-verified; ownership, approval, SSRF, encryption and failure paths were tested.
- Visual editing is supported through existing inspector/source selection mapping; no DOM click-to-source overlay is injected into opaque-origin preview iframes.
