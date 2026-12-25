# Phases 36-42 delivery, ledger and acceptance

This is the single source of truth for the additive Phases 36-42 extension:
multi-agent graph orchestration with 14 isolated agents, versioned skills and
prompt registries, a plan-gated connector ecosystem with an encrypted vault,
backend zero-trust task-token authorization, HITL interrupts/checkpoints,
extended kill-switch propagation, and eight verified end-to-end workflows.

Phases 1-35 are immutable: every change is additive (new migrations, tables,
packages, services, API routes, admin subpages, Studio panels and tests). Existing
tables, APIs, workflows, acceptance criteria, `/admin/connectors` and
`/admin/agents/skills` remain intact. Existing Phase 17 feature evaluation was
extended rather than replaced, and Phase 25-35 kill-switch propagation gained an
optional graph revocation port.

## 1. Phase ledger

| Phase | Scope | State | Evidence |
| --- | --- | --- | --- |
| 36 | Multi-agent graph orchestration: 14 isolated registered agents, supervisor-only user routing, Postgres-backed checkpoints, observability tables, `studio.graph.enabled` flag, local LangGraph-style runtime | **VERIFIED** locally; live LangGraph package and remote model provider **BLOCKED_BY_EXTERNAL_DEPENDENCY** (`@langchain/langgraph` absent; `AGENT_MODEL_PROVIDER_URL/TOKEN` unset) | `packages/agent-graph`, `packages/agent-registry`, `apps/web/src/features/phase36/{bootstrap,graph-service}.ts`, migrations `3600`/`3604`/`3605`/`3606`, `tests/security/phase36/graph-and-policy.spec.ts`, WF-1/WF-2/WF-7 |
| 37 | Versioned skills registry: `draft -> in_review -> approved`, separate `skill.edit`/`skill.approve`, SHA-256 manifest integrity, allowlist bounded by agent, untrusted instruction labeling, approved-only serving, session pinning | **VERIFIED** | `packages/skills-registry`, `apps/web/src/features/phase36/admin-services.ts`, migration `3601`, `/admin/skills` + `/api/admin/skills`, `/api/studio/skills`, `tests/security/phase36/admin-and-injection.spec.ts`, WF-8 |
| 38 | Versioned prompt library: typed prompts (`system|task|agent|skill|guardrail`), resolution hierarchy `guardrail -> agent system -> skill -> task -> user`, immutable platform guardrails, publish-time secret scan and variable/tool validation, entitlement errors `PROMPT_NOT_ENTITLED`/`PROMPT_VARIABLE_MISSING` | **VERIFIED** locally; live model invocation remote leg **BLOCKED_BY_EXTERNAL_DEPENDENCY** (no provider credentials) | `packages/prompt-library`, `admin-services.ts`, migration `3602`, `/admin/prompts` + `/api/admin/prompts`, `/api/studio/prompts*`, `admin-and-injection.spec.ts`, WF-8 |
| 39 | Plan-gated connector ecosystem: AES-256-GCM vault with AAD + key versions, single-use 15-minute OAuth state, session grants with capability handles, fail-closed execution, honest catalog, custom REST (test-gated) and custom MCP (coming soon), admin plan policies | **VERIFIED** with injected fake provider transport; live Stripe/Supabase APIs, real OAuth providers and external MCP servers **BLOCKED_BY_EXTERNAL_DEPENDENCY** (provider credentials/network unset) | `packages/connector-gateway`, `connector-service.ts`, migrations `3603`/`3606`, `/admin/connectors/{plan-policies,catalog,custom,mcp}`, `/api/admin/connectors/*`, `/api/studio/connectors/*`, `tests/security/phase36/connectors.spec.ts`, WF-4/WF-5 |
| 40 | Zero-trust task-token authorization outside the model: HMAC-SHA256 task-bound tokens, hashed token storage, rotation/revocation, backend policy engine with structured `PolicyDenied`, `security_policy_decisions` + `agent_tool_authorizations`, plan matrix Free/Starter/Pro/Plus(Business)/Enterprise, identical `FEATURE_RESTRICTED` on UI/REST/MCP/graph surfaces, cache invalidation within 60s, admin Graph Runs view | **VERIFIED** locally; hosted Supabase execution/pgTAP and live Clerk production identity **BLOCKED_BY_EXTERNAL_DEPENDENCY** (`SUPABASE_URL`/keys, production Clerk keys unset) | `packages/agent-graph/src/{token,policy}.ts`, `apps/web/src/features/phase36/{bootstrap,graph-service,connector-service}.ts`, migration `3605`/`3606`, `/admin/security/graph-runs`, `graph-and-policy.spec.ts`, `connectors.spec.ts`, WF-5/WF-6 |
| 41 | HITL interrupts and checkpoints plus extended kill switch: approve/edit/reject/respond semantics, checkpoint persistence/resume after timeout without duplicate steps, graph thread/checkpoint/interrupt/token termination with `graph_thread_terminated` verification in the 5s SLA | **VERIFIED** locally; live Clerk session revocation and hosted runtime **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `packages/agent-graph/src/runtime.ts`, `packages/emergency-control` graph revocation port, `graph-service.ts`, `tests/security/phase36/graph-and-policy.spec.ts`, `tests/security/kill-switch/kill-switch.spec.ts`, WF-3/WF-6/WF-7 |
| 42 | Eight verified E2E workflows, admin/Studio surfaces, documentation and evidence | **VERIFIED** locally (8/8 workflows; fake provider transport + local JSON store); live external integrations **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `tests/e2e/workflows/phase42-multi-agent-workflows.spec.ts`, `docs/verification/phase-36-42-evidence.md`, this document |

## 2. Guardrails preserved

| Rule | Enforcement |
| --- | --- |
| Phases 1-35 immutable | No existing table/API/workflow altered or removed. Additive migrations `3600`-`3606` (28 new tables), five new packages, new admin subpages/APIs and Studio panels. Existing `/admin/connectors` and `/admin/agents/skills` pages/APIs preserved; Phase 17 feature policy extended additively. |
| RLS ENABLED + FORCED for every tenant table in same migration | All 28 new tables use `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` in their creating migration (`p3642_*` policies). Vault record tables deny direct authenticated access; gateway service role is required and reads are audited. RLS gate passes for all 243 public tables. |
| `org_id` derived only from Clerk JWT | Every route/service resolves org from `requireAuthContext`/security permission context (v1/v2 ID coalesce); client input never supplies `org_id`. Cross-tenant checkpoint/run/interrupt reads return 404. |
| Authorization never inside the model | Every tool call, skill load, prompt use and connector call is authorized by backend policy using signed HMAC-SHA256 task tokens (`task_id`, `session_id`, `org_id`, `user_id`, `agent_key`, `allowed_tools[]`, `plan_key`, `risk_ceiling`, `issued_at`, `expires_at`, key version). Model proposals are denied outside the model with structured `PolicyDenied`. |
| No ordinary user receives raw source, raw terminal output, or unredacted connector tokens | Backend output sanitizer wraps all graph run/checkpoint/interrupt responses (`sanitizeToolCallForClient`, `sanitizePlanForClient`, `sanitizeGraphRunForClient`, `sanitizeGraphInterruptForClient`, `sanitizeGraphCheckpointForClient`, `safeOutcome`) and connector responses expose only capability handles/account metadata (never vault secrets). WF-1/WF-2/WF-4/WF-6 verify. |
| External integrations fail closed | Missing key material (`AGENT_TASK_TOKEN_SECRET`, `CONNECTOR_VAULT_KEY*`), expired/revoked tokens, signature mismatch, missing plan entitlement, revoked grant/credential or provider outage throws structured errors (`TASK_TOKEN_INVALID`, `REAUTH_REQUIRED`, `GRANT_REQUIRED`, `FEATURE_RESTRICTED`, `POLICY_DENIED`, `PROVIDER_ERROR`) without silent fallback. Demo token fallback exists only when `ALLOW_DEMO_MODE=true`. |
| 14 separate isolated agents; only supervisor talks to user | `packages/agent-registry` registers supervisor, coding, testing, ui_ux, backend, database, security_review, code_review, devops, documentation, research, refactor, accessibility, performance. Sub-agents use isolated child threads/runs; registry validation rejects non-supervisor user-facing routes. |
| Agent versions are immutable snapshots | `agent_versions` stores versioned snapshots; edits create a new version; running sessions keep their existing version. |
| Skills lifecycle and integrity | Drafts never served; `current_version_id` stays null until approved; `skill.approve` is separate from `skill.edit`; SHA-256 manifest hash verified before load (`INTEGRITY_MISMATCH`); skill tool allowlist cannot exceed its agent allowlist; instructions labeled untrusted and cannot override policy. |
| Prompts server-side only, guardrails immutable | Missing entitlement -> `PROMPT_NOT_ENTITLED`; missing variable -> `PROMPT_VARIABLE_MISSING`; publish rejects secret-like content (`scanPromptForSecrets`); guardrail overrides rejected with `GUARDRAIL_IMMUTABLE`; resolution enforces guardrail-first hierarchy. |
| Vault cryptography | AES-256-GCM with random nonce; AAD binds `service`, `alias`, `record_id`, `credential_type`, `key_version`; KMS exposes opaque key identifier (`kms_key_id = local-kms:v{n}:...`), never raw key; versioned keys via `CONNECTOR_VAULT_KEY_V{n}`; secret reads audited. |
| Connector catalog honesty | Only services with a real adapter + auth + connection test + documented operations (`stripe`, `supabase`) advertise `available`. Other catalog/MCP entries are `coming_soon` and not connectable. Custom REST becomes `available` only after successful test; custom MCP stays fail-closed/`coming_soon`. |
| HITL semantics | `approve`/`edit` re-authorize with HITL context and resume; `reject` records decision and skips the side-effecting step; `respond` records context, keeps a pending follow-up interrupt and never approves/denies. Checkpoints persist on interrupt; resume skips completed step indices without duplicate tool calls. |
| Kill switch extends to graph runtime | `TERMINATE AI AGENT`/graph termination cancels thread, marks runs/checkpoints terminated, cancels pending interrupts and revokes task tokens; `verifyGraphTermination` checks `graph_thread_terminated` and 5s SLA. `FORCE LOGOUT SESSION` invalidates tokens by session; `ISOLATE WORKSPACE` suspends graph execution via existing emergency gates. |
| Demo/external env isolation | Only sanctioned env modules read `process.env`; security invariants pass. No test uses real credentials, live provider network, or destructive host commands. |

## 3. Additive schema, packages and surfaces

- **Migrations** (`supabase/migrations` mirrored in
  `packages/db/supabase/migrations`):
  `3600_agent_registry`, `3601_skill_registry`, `3602_prompt_library`,
  `3603_connector_gateway`, `3604_graph_runtime`,
  `3605_authorization_tokens`, `3606_plan_policy_seeds`.
  New tables (28): `agent_definitions`, `agent_versions`, `skill_registry`,
  `skill_versions`, `skill_lifecycle_events`, `skill_session_pins`,
  `prompt_templates`, `prompt_versions`, `prompt_lifecycle_events`,
  `connector_catalog`, `connector_vault_records`,
  `connector_vault_key_metadata`, `gateway_connector_accounts`,
  `gateway_connector_grants`, `gateway_oauth_states`, `gateway_connector_events`,
  `custom_connector_definitions`, `custom_mcp_servers`, `mcp_registry_entries`,
  `graph_runs`, `graph_checkpoints`, `graph_interrupts`, `graph_events`,
  `agent_task_tokens`, `security_policy_decisions`,
  `agent_tool_authorizations`, `signing_key_metadata`, `studio_plan_matrix`.
- **Packages**: `@getlayers/agent-graph`, `@getlayers/agent-registry`,
  `@getlayers/skills-registry`, `@getlayers/prompt-library`,
  `@getlayers/connector-gateway`. Registered in workspace deps,
  `next.config.ts` transpilation, and `security-invariants.mjs`.
- **Feature keys**: `studio.agent.{supervisor,coding,testing,ui_ux,backend,database,security_review,code_review,devops,documentation,research,refactor,accessibility,performance}`,
  `studio.skill.premium`, `studio.prompt.premium`,
  `studio.connector.{app,chat_mcp,custom}`, `studio.graph.checkpoint_resume`,
  `studio.graph.parallel_subagents`. Feature flag `studio.graph.enabled` gates
  the graph runtime while the Phase 25 pipeline remains default/working when off.
- **Admin routes** (guarded by security permissions and audited via
  `auditSecurity`): `/admin/agents` (registry/versions), `/admin/skills`
  (lifecycle review/approve), `/admin/prompts` (versioned prompt library),
  `/admin/connectors/plan-policies`, `/admin/connectors/catalog`,
  `/admin/connectors/custom`, `/admin/connectors/mcp`,
  `/admin/security/graph-runs` (Graph Runs Security Ops view). Existing
  `/admin/connectors` and `/admin/agents/skills` remain unchanged.
- **Admin APIs**: `/api/admin/agents`, `/api/admin/skills`, `/api/admin/prompts`,
  `/api/admin/connectors/{catalog,custom,mcp,plan-policies}`,
  `/api/admin/graph-runs`, `/api/admin/graph-runs/[threadId]`,
  `/api/admin/graph-checkpoints/[checkpointId]`, `/api/admin/graph-interrupts`,
  `/api/admin/graph-interrupts/[id]/decision`.
- **Studio APIs**: `/api/studio/graph/{token,start,status,runs,runs/[threadId],resume,interrupts/[id]/decision}`,
  `/api/studio/connectors/{connect,test,grants,execute,oauth/start,oauth/complete}`,
  `/api/studio/skills`, `/api/studio/prompts`, `/api/studio/prompts/resolve`.
- **Studio UI panels**: `agents-panel`, `skills-panel`, `connectors-panel`.
- **Services**: `apps/web/src/features/phase36/{bootstrap,graph-service,connector-service,admin-services}.ts`.
- **Observability**: `graph_runs`, `graph_checkpoints`, `graph_interrupts`,
  `agent_tool_authorizations`, `security_policy_decisions`, plus `graph_events`
  lifecycle stream (`graph.thread.started`, `graph.step.completed`,
  `PolicyDenied`, `graph.interrupted`, `graph.interrupt.decided`, `graph.resumed`,
  `graph.worker_timeout`, `graph.run.completed`, `graph_thread_terminated`).
- **Plan matrix** seeded admin-editable: `max_iterations_per_task`
  3/10/25/50/custom and `max_concurrent_agents` 1/1/3/10/custom for
  Free/Starter/Pro/Plus(Business)/Enterprise. Spec `Plus` aliases existing plan
  key `business`; policy cache TTL is 30s with explicit invalidation hooks (<=60s).

## 4. Environment variables added (optional; external legs fail closed when unset)

- `AGENT_TASK_TOKEN_SECRET` — HMAC-SHA256 key material for graph task tokens.
  Required outside demo mode; demo fallback only when `ALLOW_DEMO_MODE=true`.
- `AGENT_TASK_TOKEN_SECRET_V{n}` — optional per-version signing keys for key rotation.
- `CONNECTOR_VAULT_KEY` (existing base key, key version 1) and
  `CONNECTOR_VAULT_KEY_V{n}` (e.g. `CONNECTOR_VAULT_KEY_V2`) — base64 32-byte
  AES-256 keys for vault rotation. `CONNECTOR_VAULT_KEY_ID` metadata remains
  supported. No raw key is stored in tenant-visible records.
- Existing demo/dev vars used by tests: `ALLOW_DEMO_MODE`, `NEXT_PUBLIC_APP_URL`.

## 5. External dependency matrix (honest state)

| Capability | Credentials / service | Local behaviour | Blocked leg |
| --- | --- | --- | --- |
| Live LangGraph runtime | `@langchain/langgraph` TypeScript package | Local LangGraph-style runtime (`packages/agent-graph`) implements routing, interrupts, checkpoints, resume, sanitization; verified by 30 tests + 8 workflows | Running against the real LangGraph library/service |
| Remote model provider | `AGENT_MODEL_PROVIDER_URL`, `AGENT_MODEL_PROVIDER_TOKEN` | Deterministic local supervisor planner/executor; tool policy runs outside model | Live remote LLM calls |
| Live Stripe/Supabase connector APIs | Live provider credentials/network | Real connector adapter code, vault encryption, connection test and operation execution verified with injected fetch; unconfigured/outage paths fail closed (`REAUTH_REQUIRED`/`PROVIDER_ERROR`) | Real calls to Stripe/Supabase APIs and live credential verification |
| Real OAuth provider flows | `*_CLIENT_ID` / `*_CLIENT_SECRET` for providers | OAuth state creation, binding to tenant/user/service/alias, 15-minute expiry, single-use consumption verified | Real provider authorization redirect/callback/token refresh network |
| External Streamable-HTTP MCP servers | MCP server URLs/credentials | Registry entries honest (`coming_soon`), custom MCP fail-closed, session grants/policy gating verified | Live external MCP network transport and server OAuth |
| Hosted Supabase migrations + pgTAP | `SUPABASE_URL`, service/anon keys | Static RLS gate + destructive migration gate pass; local JSON store executes all runtime paths | Applying 7 migrations and running pgTAP against hosted Postgres |
| Live Clerk production identity/revocation | Production Clerk keys | Local task-token/session revocation and DB session termination verified; kill switch confirms graph thread termination in <5s | Live Clerk session revocation propagation |

## 6. Local verification results (demo env)

Commands run from `platform/` on 2026-12-24 with `ALLOW_DEMO_MODE=true` and
`NEXT_PUBLIC_APP_URL=http://localhost:3000`; external provider credentials were
intentionally unset to prove fail-closed behaviour.

- `pnpm check-types`: 27/27 tasks successful.
- `pnpm lint`: 27/27 tasks successful (`eslint --max-warnings=0`).
- `pnpm test`: 51/51 tasks successful; web Vitest 24 files / 96 tests (68 prior
  + 20 Phase 36 security integration + 8 Phase 42 workflows); five new package
  suites 10 files / 30 tests (`agent-graph` 8, `agent-registry` 6,
  `skills-registry` 6, `prompt-library` 4, `connector-gateway` 6).
- Targeted security + workflow command: 5 files / 30 tests passed (8 Phase 42
  workflows, 7 graph/policy, 6 connectors, 7 admin/injection, 2 Phase 33
  kill-switch regression).
- `ALLOW_DEMO_MODE=true pnpm build`: 27/27 tasks successful (Next production
  build including all new admin and Studio routes).
- `node scripts/security-invariants.mjs`: 543 source files checked; env
  isolation, zero-`any`, and RLS gates green.
- `node scripts/check-destructive-sql.mjs`: 86 migration files scanned, green.
- `node packages/db/scripts/check-rls.mjs`: 243 public tables all with explicit
  `ENABLE` + `FORCE` row level security.

See `docs/verification/phase-36-42-evidence.md` for captured workflow evidence
fields, requirement-to-test mapping and the explicit blocked external legs.
