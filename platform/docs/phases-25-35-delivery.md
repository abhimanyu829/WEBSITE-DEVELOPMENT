# Phases 25-35 delivery, ledger and acceptance

This is the single source of truth for the additive Phases 25-35 extension: AI
development runtime, full-stack project intelligence and changesets, the Studio
workspace, secure agent terminal, isolated preview streaming, MCP/connector/skill
grants, validation/approval pipeline, Security Operations Centre, emergency
intervention/kill switch and adversarial security.

Phases 1-24 are immutable: all work is additive (new packages, tables, routes,
services and UI surfaces). Phases 14-24 tables/APIs were not modified except
additive seed calls (`ensureAgentSeed()`) and an additive Level 4 changeset panel
on `/admin/approvals`.

## 1. Phase ledger

| Phase | Scope | State | Evidence |
| --- | --- | --- | --- |
| 25 | AI development runtime, 26-step orchestrator, context resolver, output sanitizer, model routing/privacy | **VERIFIED** (local provider); external remote model provider **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `packages/agent-runtime`, `apps/web/src/features/agent/{tasks,model,manifest}.ts`, `agent-runtime.test.ts`, `phase25-35.test.ts` |
| 26 | Editor sessions, workspace lifecycle, server-side state machine, runtime access gates | **VERIFIED** | `apps/web/src/features/agent/sessions.ts`, `/api/editor/sessions/*`, `phase25-35.test.ts`, `phase25-35.spec.ts` |
| 27 | Project intelligence, source access broker, staged changesets, 14-step validation, Level 1–4 approvals, commit/rollback as new revision | **VERIFIED** | `changesets.ts`, `manifest.ts`, `/api/editor/changesets/*`, `/api/editor/projects/[id]/manifest`, `phase25-35.test.ts` |
| 28 | Secure agent terminal: structured executable+args only, policy engine precedence, dangerous op detection, egress allowlist, resource budgets, output redaction | **VERIFIED** locally with fake runtime; live remote runner **BLOCKED_BY_EXTERNAL_DEPENDENCY** (`AGENT_TERMINAL_RUNNER_URL/TOKEN`) | `packages/agent-terminal`, `features/terminal/terminal.ts`, `/api/editor/terminal/*`, `/api/admin/agents/terminal-policies/*`, `/api/admin/agents/network-policies` |
| 29 | Isolated preview streaming: opaque stream, hashed session-bound ticket, viewport/input validation, TTL cleanup | **VERIFIED** locally with fake provider; live remote browser provider **BLOCKED_BY_EXTERNAL_DEPENDENCY** (`PREVIEW_STREAM_PROVIDER_URL/TOKEN`) | `packages/preview-stream`, `features/preview/preview.ts`, `/api/editor/preview/*`, `preview.test.ts` |
| 30 | Unified tool gateway + session-scoped connector/MCP/skill grants, least privilege, skill manifest integrity, pending skills non-executable | **VERIFIED** | `packages/tool-gateway`, `packages/skills`, `features/skills/grants.ts`, `/api/editor/skills/request`, `/api/admin/agents/skills/*`, `tool-gateway.test.ts`, `skills.test.ts` |
| 31 | Threat detection, risk scoring, response rules, incident lifecycle, red alert outbox with dedupe/retry/ack and no secrets/source | **VERIFIED**; live email webhook **BLOCKED_BY_EXTERNAL_DEPENDENCY** (`SECURITY_ALERT_WEBHOOK_URL/TOKEN`) | `packages/threat-detection`, `features/security/{security,alerts}.ts`, `/api/admin/security/*`, `/api/cron/security-alerts` |
| 32 | Security Operations Centre UI + live session investigation, terminal inspector, policy/model/tool/connector governance pages | **VERIFIED** | `apps/web/src/app/admin/security/**`, `components/admin/{AdminSecurityPanels,AdminAgentControls,AdminEmergencyPanel,SecurityOverviewPage}.tsx`, `phase25-35.spec.ts` |
| 33 | Emergency intervention/kill switch: distributed per-subsystem revocation, verification, 5s SLA, escalation, account suspension/workspace quarantine preserving data | **VERIFIED**; external Clerk revocation tracked as pending/not_applicable **BLOCKED_BY_EXTERNAL_DEPENDENCY** | `packages/emergency-control`, `features/security/emergency.ts`, `/api/admin/security/sessions/[id]/*`, `/api/admin/security/users/[id]/suspend`, `/api/admin/security/global-controls`, `/api/cron/termination-verify` |
| 34 | Adversarial security: prompt injection/exfil detection, secret redaction, sensitive file exclusion, source-disclosure refusal, safe output contract, break-glass MFA+dual approval source inspection | **VERIFIED** | `packages/context-security`, `output-sanitizer.ts`, `security.ts` (`requestBreakGlass`/`approveBreakGlass`/`inspectProjectSource`), `tests/security/adversarial-fixtures.md` |
| 35 | Production verification, UI integration, documentation and evidence | **VERIFIED** locally; external live credentials **BLOCKED_BY_EXTERNAL_DEPENDENCY** | This document + `docs/verification/phase-25-35-evidence.md` |

## 2. Guardrails preserved

| Rule | Enforcement |
| --- | --- |
| Phases 1-24 immutable | No existing table dropped/altered destructively; 17 additive migrations `2500`–`3400` + seeds (`2504`, `3002`). Existing `/admin/approvals` only gained an additive Level 4 changesets panel. |
| RLS ENABLED + FORCED per table in same migration | `scripts/generate-phase25-migrations.mjs` emits ENABLE + FORCE for every new table. `security-invariants.mjs` scans 463 source files, 215 public tables all RLS ENABLE+FORCE; destructive SQL gate scans 72 migration files (36 files mirrored in both migration directories). |
| `org_id` only from Clerk JWT | All API routes use `requireAuthContext`/`requirePlatformAdmin`/security permissions; services derive org from auth. |
| Control plane never executes generated code | Planner only proposes structured tool calls; file edits go through broker → staged changeset → validation → sandbox provider; terminal executes only via external isolated runtime (fails closed when unconfigured). |
| No raw source / repo / terminal output to ordinary users | `sanitizeAgentSummary` + `detectSourceDisclosure` backend-enforced; changeset summaries contain counts/status only; terminal user view exposes metadata + redacted summary; preview is opaque stream not app iframe; admin raw output requires dedicated permission and redacted storage. |
| Agent cannot grant itself permissions | Level derived by `classifyTask` stored server-side; Level 3 needs explicit user approval, Level 4 needs platform admin; tool gateway checks session grants + skill integrity; terminal policy precedence platform > admin > workspace > project > user-approved > agent-task. |
| Validation never falsely passes | Critical step failure marks `validation_failed`; commit requires `validation_status === "passed"`. |
| Rollback creates new revision | `rollbackChangeset` creates a new changeset from the committed snapshot and requires fresh approval/validation; history rows immutable. |
| Kill switch 5s SLA + per-subsystem confirmation | `emergency-control` propagates bff, agent_runtime, terminal_broker, workspace_runtime, preview_stream, mcp_server, external_identity; incomplete/failed subsystems produce incident + verification escalation. |
| Suspension/quarantine never deletes data | Reversible state rows (`account_security_states`, `workspace_security_states`); project files/financial rows preserved (explicitly tested). |
| Red alerts contain no secrets/source | Subject `CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME`; body redacts secrets; dedupe per incident+recipient; DB incident persists with no email provider configured. |
| Admin mutations audited, permissions D.10 | `auditSecurity` writes `audit_logs` + `admin_security_interventions`; `hasSecurityPermission` gates; break-glass requires MFA, 15-minute expiry, different second admin for enterprise dual approval. |
| Safe test fixtures | `tests/security/adversarial-fixtures.md`: synthetic secret strings, metadata URLs, prompt injection text; no live malware/DDoS. |

## 3. Additive schema, packages and surfaces

- **Migrations** (`supabase/migrations` + mirror in `packages/db/supabase/migrations`):
  `2500_editor_sessions`, `2501_agent_runs`, `2502_agent_workspaces`,
  `2504_agent_runtime_seed`, `2600_manifests`, `2601_changesets`,
  `2602_changeset_rls`, `2800_terminal_tables`, `2801_network_policies`,
  `2900_preview_sessions`, `3000_skills_tables`, `3001_session_grants`,
  `3002_skill_seed`, `3100_approval_tables`, `3200_security_tables`,
  `3300_revocation_tables`, `3400_runtime_event_bus`.
- **Packages**: `@getlayers/context-security`, `@getlayers/skills`,
  `@getlayers/agent-terminal`, `@getlayers/tool-gateway`,
  `@getlayers/preview-stream`, `@getlayers/threat-detection`,
  `@getlayers/emergency-control`, `@getlayers/agent-runtime`.
- **Studio routes** (`/studio` and `/studio/editor/[projectId]/*`): workspace,
  preview, changes, changes detail, history, integrations, security, settings,
  deployments. Existing `/studio/[id]` classic editor is unchanged.
- **Admin routes**: `/admin/security` (+ overview, live-sessions + detail,
  agent-sessions, terminal + detail, command-events, threat-detection, alerts,
  incidents + detail, blocked-operations, revocations, policies + new/edit,
  models, tools, connectors, audit, settings),
  `/admin/agents/{terminal-policies,network-policies,skills}` (+ pending/detail),
  `/admin/models/routing`, additive Level 4 panel on `/admin/approvals`.
- **APIs**: `/api/editor/sessions/*`, `/api/editor/agent/tasks/*`,
  `/api/editor/changesets/*`, `/api/editor/projects/[id]/manifest`,
  `/api/editor/terminal/*`, `/api/editor/preview/*`, `/api/editor/skills/request`,
  `/api/admin/models/routes`, `/api/admin/agents/*`,
  `/api/admin/security/*`, `/api/cron/{security-alerts,preview-cleanup,termination-verify}`.
- **Worker jobs**: `security-alerts`, `preview-cleanup`, `termination-verify` added to env defaults and worker schedule.

## 4. Environment variables added (all optional, fail closed when unset)

See `.env.example` Phase 25-35 block: `AGENT_TERMINAL_RUNNER_URL/TOKEN/TIMEOUT_MS`,
`PREVIEW_STREAM_PROVIDER_URL/TOKEN/TTL_SECONDS`,
`SECURITY_ALERT_WEBHOOK_URL/TOKEN/RECIPIENTS/PRIMARY_EMAIL/ADMIN_EMAILS`,
`AGENT_MODEL_PROVIDER_URL/TOKEN/NAME/MODEL/MAX_OUTPUT_TOKENS`,
`WORKER_SECURITY_ALERTS_INTERVAL_MS`, `WORKER_PREVIEW_CLEANUP_INTERVAL_MS`,
`WORKER_TERMINATION_VERIFY_INTERVAL_MS`; `WORKER_JOBS` default includes the three new jobs.

## 5. External dependency matrix (honest state)

| Capability | Credentials / service | Local behaviour | Blocked leg |
| --- | --- | --- | --- |
| Remote terminal runner | `AGENT_TERMINAL_RUNNER_URL`, `AGENT_TERMINAL_RUNNER_TOKEN` | Structured validation/policy/dangerous-op/egress run locally; allowed exec fails closed `TERMINAL_NOT_CONFIGURED`; broker verified with injected fake runtime | Shell-free exec inside real isolated container/VM |
| Isolated preview stream | `PREVIEW_STREAM_PROVIDER_URL`, `PREVIEW_STREAM_PROVIDER_TOKEN` | Ticket/session/input/viewport validation verified; creation fails closed `PREVIEW_NOT_CONFIGURED`; UI shows configuration notice + retry | Remote browser frames over opaque stream |
| External model provider | `AGENT_MODEL_PROVIDER_URL`, `AGENT_MODEL_PROVIDER_TOKEN` (or provider key) | Built-in deterministic local planner runs full 26-step flow; remote route fails closed `PROVIDER_NOT_CONFIGURED` | Live remote LLM calls |
| Transactional red alert email | `SECURITY_ALERT_WEBHOOK_URL`, `SECURITY_ALERT_WEBHOOK_TOKEN` | Outbox persists, dedupes, retries; delivery returns `providerConfigured: false`; delivery success/failure verified with injected fake fetch | Real email/webhook delivery |
| Clerk external session revocation | Clerk production keys | Local capability revocation + DB session termination complete; external status `not_applicable` in demo / `pending` until worker confirmation | Live Clerk session revocation |
| Hosted Supabase + pgTAP | `SUPABASE_URL`, service/anon keys | Static RLS gate + destructive SQL gate + local JSON store verified | Executing 17 migrations and pgTAP against hosted Postgres |

## New capabilities added in the completion pass

- Global emergency controls now enforced for `agent_execution`, `terminal`, `model_provider`, `connector`, `mcp`, `egress`, `new_editor_sessions` and `project_suspension`; terminal egress reads the active default-deny network policy plus the egress kill switch.
- Admin-configurable runtime usage budgets (`security.usage_limits`) enforced before new sessions, agents, previews, terminal requests, connector executions and MCP operations; agent/terminal execution timeouts capped; editable from `/admin/security/settings`.
- Agent tasks support bounded execution timeout, true in-flight abort/cancel (delegate callbacks reject after abort so late writes cannot overwrite state), recoverable `FAILED`/`CANCELLED` state preserving the last verified revision, and `POST /api/editor/agent/tasks/[id]/retry`.
- Remote model tool contract supports `terminal.exec`, `mcp.use` and all full-stack tool aliases; full-stack aliases are validated against the detected manifest (`INVALID_FOR_FRAMEWORK`); terminal commands are validated against the framework manifest.
- MCP gateway now has a real Streamable-HTTP JSON-RPC client with encrypted token storage (`mcp_connections.credential_ref` via `ConnectorVault`), `POST /api/mcp/connections/[id]/authorize`, session-grant mapping in gateway context, `mcp_tool_audit` records and fail-closed unauthorized handling.
- Session-enabled skill manifests are attached to planning context as clearly labeled untrusted guidance; tampered skills are rejected by integrity checks.
- Preview hardening: stream proxy accepts only opaque media/multipart content types, returns CSP/nosniff headers, preview iframe is fully sandboxed without `allow-same-origin`, sliding 30-minute inactivity TTL, and committed changes trigger best-effort remote browser refresh.
- Break-glass/security pages: every `/admin/security/*`, `/admin/agents/*` and `/admin/models/routing` page guards directly with D.10 permission (`requireSecurityPagePermission` -> HTTP 403); red-alert banner with critical counts/open incidents/latest link and optional audible alert in AdminShell; incident detail containment controls (terminate/force logout/isolate/suspend); unacknowledged incident escalation job integrated into `/api/cron/security-alerts`.
- Studio UI: left nav sections (Pages, Visual structure, Design components, Theme settings, Assets, Database services, Authentication services, API functionality, Deployments, etc.), additive safe section pages, per-region error boundaries, structured Agent Terminal panel (no raw output), expanded inspector properties, toolbar Undo (rollback changeset), pending-change/save status, deploy/account/preview controls.
- Terminal policy profiles support versioned history, duplicate, rollback, plan/user/project assignments, exceptions and temporary block enforcement at request time.
- Model privacy policies editable from `/admin/models/routing` and `/admin/security/models` (retention, training, regional, DPA, context policy, max bytes, secret redaction, self-hosted).
- Internal event bus emits the missing lifecycle events (`agent.run.started`, `terminal.approved`, `terminal.blocked`, `security.event.detected`, `security.incident.created`, `security.session.contained`).
- Migration generator fixed to avoid duplicate `created_at` columns in generated SQL; all 17 migrations regenerated in both migration directories.
- Executable Phase 34/35 specs added under `tests/security/*` (source protection, terminal security, agent security, kill-switch, email alerts) and `tests/e2e/workflows/workflow-1..8*.spec.ts`; included in `@getlayers/web` Vitest run.

## 6. Local verification results (demo env)

Commands from `platform/` with `ALLOW_DEMO_MODE=true` and `NEXT_PUBLIC_APP_URL=http://localhost:3000`:

- `pnpm check-types`: 22/22 tasks pass (strict TS, exactOptionalPropertyTypes).
- `pnpm lint`: 22/22 tasks pass (`eslint --max-warnings=0`).
- `pnpm test`: 41/41 tasks pass; web now runs 20 test files / 68 tests, including
  the original 28 web tests, 12 Phase 25-35 integration tests, 9 completion
  integration tests (global controls, usage budgets, timeout/retry, MCP gateway,
  preview content type, escalation, permissions) and 19 executable specs under
  `tests/security/*` and `tests/e2e/workflows/workflow-1..8*.spec.ts`; the 8 new
  package suites keep 39 tests. All pass.
- `pnpm build`: 22/22 tasks pass (Next 16.5.3 production build including all new
  Studio section routes and security/agents admin routes).
- Playwright E2E: 14/14 pass (7 smoke + 4 phase14-24 + 3 phase25-35), including
  Studio section routes, no source in rendered workspace, agent task
  auto-commit with no source leaked, kill switch under 5s, Security Operations
  Centre and admin governance pages render.
- `node scripts/security-invariants.mjs`: 482 source files green; 215 public
  tables RLS ENABLE + FORCE.
- `node scripts/check-destructive-sql.mjs`: 72 migration files green.
- Root static site (`../index.html`, `../assets/`) untouched.

See `docs/verification/phase-25-35-evidence.md` for detailed evidence mapping and commands.
