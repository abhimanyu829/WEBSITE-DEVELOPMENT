# Editor Subsystem Upgrade — Phase 0 Baseline Audit & Gap Analysis

Recorded: 2026-12-28
Scope: additive upgrade of the existing Editor/Studio subsystem only. Existing admin, auth, billing, marketplace, pricing, payment, dashboard and Phases 25–52 behavior is preserved.

## 1. Baseline architecture observed before this upgrade

### UI / entry points
- Primary three-panel editor: `/studio/[id]` -> `apps/web/src/components/studio/StudioWorkspace.tsx`.
  - Left: AI chat assistant with optimistic streaming indicator, edit quota, model selector, verification badges, retry and feedback.
  - Center: live preview iframe (opaque origin) with desktop/tablet/mobile widths, refresh and signed preview link.
  - Right: metadata-only file list + per-file version history (raw source intentionally removed by the Phase 45–52 security pass; `/api/projects/[id]` and `/api/studio/projects/[id]/files` return metadata only).
- Secondary editor workspace: `/studio/editor/[projectId]` (Phases 25–35) with design inspector, preview stream pane, instruction panel, changesets, operations, grants and terminal request UI.
- Editor services: `apps/web/src/features/studio/{studio-edit-pipeline.ts,workspace-service.ts,guard.ts,sections.ts}`, `apps/web/src/features/agent/*`, `apps/web/src/lib/services/ai-pipeline.ts`.

### Persistence and migrations
- Supabase Postgres migrations mirrored between `supabase/migrations/` and `packages/db/supabase/migrations/` (72 files before this upgrade, 73 after adding `4720_editor_workspace_platform.sql`).
- Existing editor tables: `projects`, `project_files`, `project_file_versions`, `templates`, `template_files` (legacy `template_versions` table existed but was not populated), `project_code_index`, `project_file_hashes`, `project_sandbox_bindings`, `sandbox_recovery_events`, `studio_agent_runs`, `studio_edit_attempts`, `studio_verification_results`, `project_workspace_versions` was absent, etc.
- Store abstraction: `BaseStore` (`packages/db/src/base-store.ts`) with `LocalStore` JSON fallback (tests/dev) and `SupabaseStore` Postgres adapter.

### AI edit pipeline
- `runStudioAgentAiEdit` (`studio-edit-pipeline.ts`): model resolve -> idempotency/entitlement reserve -> agent loop (`@getlayers/studio-agent`) -> verification -> `applyFileOperations` -> sandbox sync -> `indexProjectCode`.
- Existing code intelligence: regex/symbol index + adaptive context builder (`@getlayers/studio-code-intel`), no true TypeScript AST, dependency graph, framework/DB/env detection, or persisted workspace knowledge.
- Existing provider abstraction (`packages/ai`, custom providers, fallback) and complexity/task classification (`@getlayers/studio-agent`), but no SSE progress stream or workspace cancellation endpoint for the primary editor.

### Template versioning & isolation
- `createVerifiedTemplate` validates static artifacts, then `BaseStore.createTemplate` stores `templates` + `template_files`; `createProjectFromTemplate` copied mutable `template_files` at runtime.
- `template_versions` table existed but was never written. `projects` had a `template_id` but no frozen template version/hash columns.
- Project authorization was organization-scoped via `getProjectForOrg`; there was no per-user editor workspace record, so two users in one org shared project visibility at the service layer.

### Preview & sandbox
- Workspace sandbox bindings + recovery (`@getlayers/studio-workspace`), provider abstraction (`@getlayers/sandbox`: local-html + remote HTTP + k8s-gvisor adapter), heartbeat/expiry cleanup. Preview URLs are HMAC-signed (`apps/web/src/lib/preview-token.ts`) with opaque-origin preview route.
- No persisted preview health history, no version-confirmed refresh response, no remote preview URL validation policy, no explicit resource-limit config surface.

### Security baseline
- Prior Phase 45–52 hardening present and preserved: env isolation, RLS ENABLE+FORCE gate, destructive-SQL gate, metadata-only GET source APIs, prompt-injection scanning, secret redaction, command allowlist, SSRF blocklists, rate limits, scheduler/worker guards.
- `node scripts/security-invariants.mjs`, `node packages/db/scripts/check-rls.mjs`, `node scripts/check-destructive-sql.mjs` were green at baseline.

## 2. Gaps against the Master Super-Engineering Prompt

| Area | Gap found |
| --- | --- |
| Phase 1 isolation | No per-user workspace binding; no immutable template snapshots; project creation read mutable template rows; no cross-user isolation tests. |
| Phase 2 project understanding | Regex-only index; no real AST parsing, dependency graph, framework/route/component/DB/auth/env/test inventory, persisted knowledge, incremental file-hash diffing, or semantic/symbol search. |
| Phase 3 AI editing | No requirement extraction/ledger with per-requirement evidence; no honest partial completion status; no SSE progress streaming or cancellation-aware commit gate; no workspace locking. |
| Phase 4 full-stack/DB | No workspace-isolated dev database/migrations/query test path; no encrypted external DB connection records; no migration/query APIs. |
| Phase 5 sandbox | Lifecycle/recovery existed, but no explicit policy surface for resource limits/TTL/isolation config and no policy validation. |
| Phase 6 preview | No health-check persistence, no version-confirmed refresh, no preview URL policy validation endpoint. |
| Phase 7 versioning | No workspace-level checkpoints/diffs/rollback (only per-file restore + deployment history); no workspace locks. |
| Phase 8 UX/source/assets | Right panel showed metadata only by security design; no authorized read-only source explorer with syntax highlighting/search/line selection; no workspace asset management; no requirements/checkpoints/knowledge/DB panels. |
| Phase 9–11 verification | Need dedicated editor-platform unit/service/route tests, security regression gates, build verification and truthful evidence ledger. |

## 3. Architectural decisions made during this upgrade
- **Additive only**: new tables in `4720_editor_workspace_platform.sql`, new services under `apps/web/src/features/editor-platform/`, new `/api/editor/...` routes, additive UI component `StudioRightPane.tsx` + `EditorSourceExplorer.tsx` wired into the existing Studio right pane (existing Files/Versions tab retained).
- **Do not reopen raw source leaks in public GET APIs**: raw source is available only through the new server-authorized, ownership-checked, sensitive-path-filtered, secret-redacted `/api/editor/projects/[id]/source` endpoint with audit logging.
- **Per-user workspaces**: `editor_workspaces` records bind a project to one owner; `requireEditorProject` enforces tenant scope + owner (or platform admin) on every new editor endpoint. Platform admins retain support access. Existing org-scoped APIs remain unchanged for backwards compatibility.
- **Immutable template versions**: `template_versions` is append-only; `BaseStore` records a snapshot on create/update/publish and `createProjectFromTemplate` clones from the latest snapshot, storing `source_template_version`/`source_template_hash` on the project and binding the snapshot in `editor_workspaces`.
- **Workspace-isolated database**: each project gets a hash-derived SQLite file/namespace under `EDITOR_DATABASE_DIR` (default `.data/editor-databases`), with validated, non-destructive SQL migrations executed in a transaction and read-only query endpoint. External DB credentials are AES-256-GCM encrypted via `ConnectorVault` (`CONNECTOR_VAULT_KEY`), never returned, and private/metadata hosts are blocked.
- **SSE progress**: primary editor now calls `/api/editor/projects/[id]/edit/stream`, which runs the existing real edit pipeline and streams persisted run/requirement state as SSE events (`status`, `result`, `error`, `done`); disconnect/cancel calls the cancellation endpoint, and the pipeline checks cancellation before committing canonical changes.

## 4. Honest environment / verification boundaries
- Local/demo test runs used the JSON store fallback and local-html sandbox provider; all automated tests and production build succeeded with `ALLOW_DEMO_MODE=true`.
- Remote sandbox providers (E2B/Daytona/Modal/K8s-gVisor), external Postgres/MySQL/Mongo/Supabase connections, Clerk-authenticated multi-user sessions and real LLM provider API calls are configuration-dependent and were **not** exercised against live external infrastructure in this environment. Their code paths are validated by unit/route tests with fakes or safe local equivalents; production requires `SANDBOX_SERVICE_URL/TOKEN`, `CONNECTOR_VAULT_KEY`, Clerk and database/env secrets as documented.
- Token-by-token LLM streaming is not implemented in the pre-existing model gateway; streaming here means real persisted progress/status/stage/result SSE events from the running pipeline.
- Visual selection mapping maps preview/source line-range selections to targeted AI prompts; it does not inject a DOM click-to-source overlay into the opaque-origin preview iframe (intentionally isolated).
