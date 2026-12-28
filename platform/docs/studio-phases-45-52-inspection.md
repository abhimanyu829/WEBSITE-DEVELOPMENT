# Phases 45–52 Pre-Implementation Inspection

## 1. Studio routes and components
- Screenshot UI: `/studio/[id]` (`apps/web/src/app/studio/[id]/page.tsx`) renders
  `apps/web/src/components/studio/StudioWorkspace.tsx`.
  - Preserves: top bar, “Studio chat”, edit quota badge, error banner, chat
    messages, Good edit / Not quite, prompt composer, model selector, preview
    toggles / Refresh / Open signed preview / Preview live, Files panel with
    version footer and read-only code view, opaque-origin iframe note.
  - Client calls:
    - `GET /api/projects/[id]` (project, files, messages, models, entitlements)
    - `POST /api/projects/[id]/chat` (edit)
    - `POST /api/projects/[id]/feedback`
    - `POST /api/projects/[id]/preview-url`
    - `/api/projects/[id]/deploy`, `/rollback`, `/files/restore`
- Secondary editor UI: `/studio/editor/[projectId]` (Phase 25–35 panels) is
  separate and remains untouched.
- API handlers live at `apps/web/src/app/api/projects/[id]/...`.

## 2. Sandbox service and raw 404 source
- Provider abstraction: `packages/sandbox/src/index.ts`
  - `LocalHtmlSandboxProvider` (default in demo).
  - `RemoteSandboxProvider.request()` line ~146 throws:
    `new AppError("PROVIDER_ERROR", \`Sandbox service returned ${response.status}.\`, 502)`
    for any non-2xx provider response (including 404).
- Edit path (`apps/web/src/lib/services/ai-pipeline.ts`):
  - Creates a fresh ephemeral sandbox per attempt via
    `getSandboxProvider().create(...)`, calls `sandbox.build(handleId, currentFiles)`,
    and destroys it in `finally`.
  - No persisted project↔sandbox binding, no health check, no auto-recovery,
    no canonical-resync, no structured `SANDBOX_UNAVAILABLE` translation.
  - Catch block writes `I couldn't finish that edit: ${message}` into chat, so
    the raw literal `Sandbox service returned 404.` reaches the user. This is
    the exact screenshot failure.
  - File edits are persisted (`applyFileOperations`) BEFORE sandbox build
    verification, so a sandbox outage leaves unverified edits committed.
- Legacy agent workspace path: `apps/web/src/features/agent/sessions.ts`
  (`provisionWorkspace`, `agent_workspaces`, `getSandboxProvider()`), used by
  `/api/editor/agent/tasks`; also lacks binding/recovery.

## 3. LLM call path for Studio edits
- `POST /api/projects/[id]/chat` → `runAiEdit` (`ai-pipeline.ts`).
- Model resolution: `resolveModel` or custom provider via
  `resolveCustomEndpointForOrg` / `runCustomProviderEditCompletion`, with
  fallback to local Phase-6 model (`resolvePhase6FallbackModel`).
- Prompt assembly: `packages/ai/src/gateway.ts` `buildMessages()` builds a
  compact index plus raw files up to ~1.5 MB; large compiled `.mjs` chunks are
  excluded from prompt, but the whole file set is still passed around.
- Local deterministic model: `packages/ai/src/local-engine.ts`
  (`planWithLocalEngine`) understands CSS vars, theme overrides, visible text
  rename (fuzzy), data-edit hooks, contact form, etc.
- No tool-calling loop, no read-before-write enforcement, no per-file code
  index/retrieval/context builder dedicated to Studio, no persistent stages.

## 4. Template upload, ZIP extraction and canonical file storage
- Admin template upload: `POST /api/templates`
  → `apps/web/src/lib/services/templates.ts` `createVerifiedTemplate`.
- ZIP ingestion: `apps/web/src/lib/services/archive.ts` `extractZipTemplate`
  using `fflate`, enforcing 5 MB zip / 2 MB file / 15 MB total / 100 files,
  zip-slip/absolute/hidden/symlink/binary rejection, single-folder unwrap.
- Templates stored via `BaseStore.createTemplate` (templates + template_files).
- Project creation: `POST /api/projects` → `BaseStore.createProjectFromTemplate`
  copies template files into `project_files` (+ `project_file_versions`) and
  adds `site.json`; canonical files already live in DB. No code index or
  project sandbox binding is created at this point.

## 5. Preview iframe and signed preview URL
- Screenshot Studio preview: `StudioWorkspace.tsx` renders `srcDoc={previewHtml}`
  built from `index.html` with `sandbox="allow-scripts allow-forms allow-popups allow-modals"`
  and the opaque-origin security note.
- Signed preview endpoint: `POST /api/projects/[id]/preview-url` →
  `apps/web/src/lib/preview-token.ts` `createSignedPreviewUrl` (HMAC, 900 s);
  served by `apps/web/src/app/preview/[projectId]/route.ts` with CSP sandbox.
- Legacy streamed preview: `StudioPreviewPane` + `preview_sessions`.
- Signed preview does not check any project↔sandbox binding.

## 6. Database / extension state
- Existing tables end at migrations 4700–4705 (billing 4700–4702 + later
  security/vault migrations 4703–4705). No studio sandbox binding, recovery
  event, code index, file hash, studio agent run/attempt/verification, or
  studio feedback tables exist.

## 7. Root-cause confirmation
1. Remote sandbox provider returns HTTP 404 for an unknown/expired sandbox id.
2. `RemoteSandboxProvider.request` throws the raw message `Sandbox service returned 404.`
3. `runAiEdit` has no persisted binding and no 404 recovery/retry path; it
   propagates the raw AppError which is stored as the assistant message.
4. Edits are committed before build verification; no code index/tools/verify
   loop; large raw files are sent instead of retrieval + tool reads.
5. Static prebuilt templates (index.html + assets/js chunks + site.json) are
   not treated specially; small models get no deterministic patch protocol.

## 8. Planned additive implementation
- New migrations 4710–4715 (project_sandbox_bindings, sandbox_recovery_events,
  project_code_index, project_file_hashes, studio_agent_runs,
  studio_edit_attempts, studio_verification_results, studio_feedback).
- New packages: `studio-workspace`, `studio-code-intel`, `studio-vision`,
  `studio-testing`, `studio-agent`.
- New APIs under `/api/studio/projects/[id]/*` (workspace health, edit, files,
  preview refresh, feedback) while keeping existing routes; `runAiEdit` keeps
  the legacy path behind `STUDIO_SANDBOX_AUTORECOVERY=false` and uses the new
  recovery + agent pipeline when enabled (default true).
- Existing Studio UI preserved; additive stage indicator, friendly recovery
  states, verification badge, edited-file highlighting, and persisted feedback.
- Worker jobs for sandbox provisioning, code index rebuild and keepalive.
