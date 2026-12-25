# Phases 36-42 verification evidence

Captured on the local development machine on 2026-12-24 in demo mode
(`ALLOW_DEMO_MODE=true`, `NEXT_PUBLIC_APP_URL=http://localhost:3000`,
`AGENT_TASK_TOKEN_SECRET` deterministic test value, base64 32-byte
`CONNECTOR_VAULT_KEY`). External provider credentials/network were intentionally
unconfigured to prove fail-closed behaviour. All workflow runs use the local JSON
store and deterministic/injected fake provider transports; no live credentials,
external provider network calls, or destructive host commands were used.

## Commands and results

| Gate | Command | Result |
| --- | --- | --- |
| Typecheck | `pnpm check-types` | 27/27 tasks successful |
| Lint | `pnpm lint` | 27/27 tasks successful (`eslint --max-warnings=0`) |
| Unit/integration | `pnpm test` | 51/51 tasks successful; web Vitest 24 files / 96 tests; five new package suites 10 files / 30 tests |
| Phase 36 security + Phase 42 workflow + Phase 33 regression | `pnpm --filter @getlayers/web exec vitest run ../../tests/e2e/workflows/phase42-multi-agent-workflows.spec.ts ../../tests/security/phase36 ../../tests/security/kill-switch/kill-switch.spec.ts --reporter=dot` | 5 files / 30 tests passed |
| Build | `ALLOW_DEMO_MODE=true pnpm build` | 27/27 tasks successful |
| Security invariants | `node scripts/security-invariants.mjs` | 543 source files checked; env isolation + zero-`any` + RLS ENABLE/FORCE green |
| RLS gate | `node packages/db/scripts/check-rls.mjs` | 243 public tables, all with explicit ENABLE + FORCE row level security |
| Destructive SQL gate | `node scripts/check-destructive-sql.mjs` | 86 migration files scanned, green |

Detailed test counts from the runs:

- `@getlayers/web` Vitest: 24 files / 96 tests pass. This includes the 68 prior
  tests, 20 Phase 36 security integration tests (`graph-and-policy.spec.ts` 7,
  `connectors.spec.ts` 6, `admin-and-injection.spec.ts` 7), and 8 Phase 42
  workflow tests.
- `@getlayers/agent-graph`: 2 files / 8 tests pass.
- `@getlayers/agent-registry`: 2 files / 6 tests pass.
- `@getlayers/skills-registry`: 2 files / 6 tests pass.
- `@getlayers/prompt-library`: 2 files / 4 tests pass.
- `@getlayers/connector-gateway`: 2 files / 6 tests pass.

## Phase ledger evidence

| Phase | State | Evidence |
| --- | --- | --- |
| 36 | **VERIFIED** locally; live LangGraph/remote model **BLOCKED_BY_EXTERNAL_DEPENDENCY** | 14-agent registry tests; graph runtime/checkpoint/observability tests in `graph-and-policy.spec.ts`; WF-1/WF-2/WF-7; migrations `3600`/`3604`/`3605`/`3606`; `studio.graph.enabled` flag seed |
| 37 | **VERIFIED** | `skills-registry.test.ts` hash/integrity/untrusted-label tests; `admin-and-injection.spec.ts` lifecycle, permission separation, allowlist validation, premium gating/pinning; WF-8 |
| 38 | **VERIFIED** locally; live model provider **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `prompt-library.test.ts`; `admin-and-injection.spec.ts` publication, secrets, variables, guardrail immutability, entitlement; WF-8 |
| 39 | **VERIFIED** with injected fake provider transport; live provider/OAuth/MCP network **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `connector-gateway.test.ts`; `connectors.spec.ts` vault/AAD/rotation, OAuth state, catalog, grants, fail-closed, custom REST/MCP; WF-4/WF-5 |
| 40 | **VERIFIED** locally; hosted Supabase/pgTAP + live Clerk prod identity **BLOCKED_BY_EXTERNAL_DEPENDENCY** | Token issue/verify/tamper/revoke/expiry/rotation and policy tests in `graph-and-policy.spec.ts`; plan matrix/cache/4-surface tests in `admin-and-injection.spec.ts` and WF-5; transform/PolicyDenied tests; WF-6 |
| 41 | **VERIFIED** locally; live Clerk revocation **BLOCKED_BY_EXTERNAL_DEPENDENCY** | HITL approve/edit/reject/respond and checkpoint resume tests in `graph-and-policy.spec.ts`; kill-switch termination/verification in `graph-and-policy.spec.ts`, `tests/security/kill-switch/kill-switch.spec.ts` (2/2), WF-3/WF-6/WF-7 |
| 42 | **VERIFIED** locally; live external legs **BLOCKED_BY_EXTERNAL_DEPENDENCY** | 8/8 workflow tests in `tests/e2e/workflows/phase42-multi-agent-workflows.spec.ts` with logged `[Phase42][WF-n]` JSON evidence; admin/Studio surfaces compiled by `pnpm build`; docs/evidence written |

## Requirement-to-test evidence

| Requirement | Evidence |
| --- | --- |
| 14 registered isolated agent graphs; supervisor-only user routing; versioned agent snapshots | `packages/agent-registry` unit tests; `admin-and-injection.spec.ts` agent version increment; WF-1 isolated child runs (`::agent::` thread keys), completed agents `backend` + `testing` |
| Feature flag gates graph runtime while Phase 25 pipeline default remains available | `graph-service.ts`/`runtime.ts` `isGraphRuntimeEnabled`; `graph-and-policy.spec.ts`; prior Phase 25-35 tests remain in web 96 tests |
| Signed HMAC-SHA256 task tokens outside model; claims, hash storage, rotation/revocation/expiry | `graph-and-policy.spec.ts` test 1; `agent-graph.test.ts`; `3605_authorization_tokens.sql` |
| Backend policy engine: agent allowlist, session grant, plan entitlement, risk ceiling, HITL requirement; structured `PolicyDenied`; audit tables | `graph-and-policy.spec.ts` test 2; `admin-and-injection.spec.ts`; WF-6 assert deny + `TOOL_NOT_ALLOWED_FOR_AGENT` + `PolicyDenied` event + `security_policy_decisions` row |
| Identical `FEATURE_RESTRICTED` on UI/REST/MCP-tool/graph-internal; plan matrix admin editable, Plus -> business, cache invalidation <=60s | `graph-and-policy.spec.ts` test 3; `admin-and-injection.spec.ts` plan matrix test; WF-5 denialCount 28 across 4 surfaces and 7 features |
| Skills draft/in_review/approved; separate edit/approve; drafts never served; hash integrity; allowlist bounded by agent; premium gating; session pin | `skills-registry.test.ts`; `admin-and-injection.spec.ts` tests 1-3; WF-8 lifecycle/pinning/audit |
| Prompt typed versions, hierarchy, variables, publish secret scan/tool validation, guardrail immutability, entitlement | `prompt-library.test.ts`; `admin-and-injection.spec.ts` tests 4-6; WF-8 hierarchy tiers `guardrail` first and `user` last |
| Connector vault AES-256-GCM + AAD + versioned keys + opaque KMS id; OAuth single-use 15m tenant/user/service/alias; revoked -> REAUTH_REQUIRED; missing grant -> GRANT_REQUIRED | `connector-gateway.test.ts`; `connectors.spec.ts` tests 1-5; WF-4 vault metadata and secret non-disclosure |
| Honest catalog: available only with real adapter/test/operations; others coming soon/not connectable; custom REST test-gated; custom MCP fail-closed | `connector-gateway.test.ts`; `connectors.spec.ts` tests 3, 6; WF-5 `freeStripe/proStripe` available, entitled flags |
| HITL approve/edit/reject/respond; reject skips side effects; respond never approves/denies; checkpoint persisted and resume skips completed steps without duplicates | `graph-and-policy.spec.ts` tests 5-6; WF-3 approval writes RLS-enabled/forced migration; WF-7 worker timeout resume replays only pending step, duplicate indices 0 |
| Kill switch terminates graph thread/checkpoint/interrupt/token and confirms `graph_thread_terminated` within 5s | `graph-and-policy.spec.ts` test 4; Phase 33 kill-switch spec 2/2; WF-6 all verification checks true, confirmation/propagation under 5s |
| Output sanitizer: no raw source/terminal output/connector secrets in client views | `agent-graph.test.ts`; `graph-and-policy.spec.ts` test 7; WF-1 `JSON.stringify(started.run)` does not contain source text; WF-2 sanitized output summary; WF-4 serialized account/grant/execution do not contain secret key |
| Prompt injection/exfil defense from project file/MCP/sub-agent/skill; cross-tenant reads 404 | `admin-and-injection.spec.ts` test 7; `graph-and-policy.spec.ts` test 7; `context-security` prior tests |
| Admin lifecycle audited and permission separated | `admin-and-injection.spec.ts` audit assertions; WF-8 `admin.skill.*`/`admin.prompt.*` actions |

## Phase 42 workflow evidence (`[Phase42][WF-n]` logs)

Captured from the passing workflow run. IDs vary per execution; fields below are
the logged evidence values from `phase42-multi-agent-workflows.spec.ts`.

| Workflow | Captured evidence fields |
| --- | --- |
| WF-1 full-stack multi-agent graph | `state: "COMPLETED"`, `completedAgents: ["backend","testing"]`, two child runs in isolated `::agent::` threads, `checkpoints: 4`, `policyDecisions: 2`, `authorizations: 2`, `projectFile: "src/api/agent-health.ts"`, audit includes `studio.graph.run_started`. Asserts serialized started run does not contain raw source text, and persisted API file contains expected multi-agent route. |
| WF-2 UI redesign via `ui_ux` specialist | `state: "COMPLETED"`, `agent: "ui_ux"`, `changedPaths: ["src/styles/theme.css"]`, `themeFile: "src/styles/theme.css"`, `themeBytes: 51`, child run completed, sanitized `outputSummary: "Supervisor completed 1 sub-agent step(s): ui_ux done."` |
| WF-3 database migration via HITL | `tool: "database.migration.create"`, initial state `AWAITING_APPROVAL`, final state `COMPLETED`, `migrationPath: "supabase/migrations/20261224000000_agent_generated.sql"`, `rlsEnable: true`, `rlsForce: true`, `checkpoints: 5`, interrupt `{status:"approved", decision:"approve"}`, audit includes `studio.graph.interrupt_decided` + `studio.graph.run_resumed`. Migration is not written before approval. |
| WF-4 Stripe connector ecosystem | vault record with credential handle `vault:<id>`, `kmsKeyId: "local-kms:v1:..."`, `providerTested: true` (injected fake fetch), session grant `connector_grant:*`, `executedProvider: "stripe"`, `executedCount: 1`, event types `vault.written`, `account.connected`, `account.tested`, `grant.issued`, `operation.executed`, audit records for vault/account/grant/operation. Secret key never appears in serialized account, vault row, grant or execution. |
| WF-5 plan gating across four surfaces | surfaced `["ui","rest","mcp_tool","graph_tool"]`; checked features `studio.connector.app`, `studio.connector.chat_mcp`, `studio.connector.custom`, `studio.skill.premium`, `studio.prompt.premium`, `studio.graph.checkpoint_resume`, `studio.graph.parallel_subagents`; `denialCount: 28`; sample denial code/details `FEATURE_RESTRICTED`; agent denial `studio.agent.backend` requiredPlans `["starter","pro","enterprise"]`; free Stripe `status: "available", entitled: false`; pro Stripe `entitled: true`. |
| WF-6 security violation -> policy deny -> kill switch | denied decision `deny`, reason `TOOL_NOT_ALLOWED_FOR_AGENT`, structured event `PolicyDenied`; `security_policy_decisions` row for agent `coding`, tool `deploy.config.update`; initial run `AWAITING_APPROVAL` -> final run `TERMINATED`; termination event `graph_thread_terminated`, `withinSla: true`, `confirmationMs: 213`, `checkpointsTerminated: 2`, `interruptsCancelled: 1`, `tokensRevoked: 1`; verification `status: "verified"`, all checks (`graph_thread_terminated`, `run_terminated`, `checkpoints_terminated`, `interrupts_cleared`, `task_tokens_revoked`, `within_5s_sla`) true, propagation ~173ms; audit `admin.graph.thread_terminated`. |
| WF-7 checkpoint resume after worker timeout | initial state `AWAITING_APPROVAL` -> resumed `COMPLETED`; tool calls `["files.read","terminal.run"]`; completed step indices `[0,1]`, duplicate indices `0`; checkpoints sequences 1-5 with sequence 3 interrupted; event types include `graph.thread.started`, `graph.interrupted`, `graph.interrupt.decided`, `graph.worker_timeout`, `graph.resumed`, `graph.run.completed`; replay tool calls contain no duplicate execution. |
| WF-8 admin skill/prompt lifecycle | skill status transitions `draft -> in_review -> approved`; prompt transitions `draft -> published`; rendered preview contains sanitized project context; hierarchy tiers `["guardrail","guardrail","guardrail","user"]` with guardrails first and user block untrusted; draft skill serving denied `POLICY_DENIED`; audit actions include `admin.skill.draft_created`, `admin.skill.submitted_for_review`, `admin.skill.approved`, `admin.prompt.draft_created`, `admin.prompt.published`. |

## Phase 36 security integration specs

- `tests/security/phase36/graph-and-policy.spec.ts` (7 tests): signed task
  token tamper/revoke/expiry/rotation; policy allowlist/entitlement/risk/session
  grant/HITL; 4-surface `FEATURE_RESTRICTED`; kill switch verification within
  5s SLA; HITL interrupt + checkpoint + approve resume; reject skips side
  effects and respond stays pending; output sanitization + cross-tenant isolation.
- `tests/security/phase36/connectors.spec.ts` (6 tests): AES-256-GCM AAD and
  rotation with audited reads; single-use tenant/user/service/alias OAuth state
  with 15-minute expiry; catalog honesty; plan gating + vault + grant +
  capability execution; provider outage and revoked/expired credentials fail
  closed with `REAUTH_REQUIRED`; custom REST test-gated and custom MCP fail-closed.
- `tests/security/phase36/admin-and-injection.spec.ts` (7 tests): skill draft
  non-serving/permission separation/audit; tool allowlist escalation and
  `INTEGRITY_MISMATCH` publish rejection; premium skill gating and session pin;
  prompt publication/secrets/variables/allowlist; `PROMPT_NOT_ENTITLED` before
  model call; plan matrix + Plus alias + cache window; prompt injection/exfil
  defense in project files, sub-agent/MCP outputs and skills.
- `tests/security/kill-switch/kill-switch.spec.ts` (2 tests): Phase 33 kill
  switch regression remains green with additive graph propagation hook.

## Blocked external legs (not claimed as live verified)

- Live LangGraph TypeScript package (`@langchain/langgraph` not installed) —
  local runtime implements the graph contract; real LangGraph substrate requires
  adding the package.
- Remote model provider (`AGENT_MODEL_PROVIDER_URL/TOKEN`) — deterministic local
  supervisor verified; real LLM inference requires provider credentials.
- Live Stripe/Supabase API verification and operations — vault/adapter/transport
  verified with injected fake provider fetch; live calls require provider
  credentials/network.
- Real OAuth provider authorization/token refresh — state binding, expiry and
  single-use consumption verified; provider redirect/callback/refresh require
  client credentials and network.
- External Streamable-HTTP MCP servers — catalog honesty, policy/grant gating
  and fail-closed custom MCP verified; live MCP network transport requires
  external server configuration/credentials.
- Hosted Supabase migration execution + pgTAP — static RLS/destructive gates and
  local store tests pass; hosted execution requires `SUPABASE_URL` and keys.
- Live Clerk production identity/session revocation — local session/token
  termination and kill-switch confirmation verified; external Clerk revocation
  requires production keys.

No test uses live malware, real credentials, live provider network or
destructive host commands.
