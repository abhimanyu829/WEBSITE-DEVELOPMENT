# Studio Engine API Reference

All BFF routes require the normal authenticated web session (`requireAuthContext`) and enforce project ownership via `requireEditorProject` unless explicitly noted as token-only preview render. Responses follow the existing `{ data: ... }` envelope and `{ error: { code, message, details? } }` error envelope.

## 1. BFF routes (`/api/studio/*`)

### POST `/api/studio/chat`

Primary UI chat/edit endpoint. Streams `text/event-stream`. `POST /api/studio/agent/task` is an alias that uses the same authenticated, quota-enforced BFF pipeline and engine `/api/v1/agent/task` backend.

Request body (zod validated):

```json
{
  "projectId": "project-uuid",
  "prompt": "Make the header black",
  "mode": "auto | chat | explain | review | build | debug | test | terminal",
  "lockedMode": "chat | explain | review | build | debug | test | terminal (optional)",
  "modelConfigId": "optional model registry id",
  "idempotencyKey": "8..120 chars optional"
}
```

Behavior:

- Validates auth, rate limit and workspace ownership before any engine call.
- If `STUDIO_ENGINE_URL` and `STUDIO_ENGINE_JWT_SECRET` are not both configured, delegates the exact request to the existing TypeScript stream (`/api/editor/projects/[id]/edit/stream`).
- Reserves one `ai_edits` entitlement for explicit edit modes or likely edit prompts. Exhausted quota returns HTTP `402` with `error.code = "ENTITLEMENT_REQUIRED"` before contacting the engine. Auto chat/explain/read-only replies are refunded and cost zero edits; failed/cancelled edits are refunded too.
- Sends canonical non-sensitive project files to `POST /api/v1/agent/task` with a service JWT and streamed events.
- Commits changed files server-side via `applyFileOperations` (version history + AI flag) and never streams raw source.
- Persists chat messages, `generation_runs`, `studio_agent_runs`, usage and audit records.

Forwarded SSE events: `started`, `status`, `mode_classified`, `stage_progress`, `stage_start`, `tool_call`, `token`, `verification_start`, `verification_result`, `security_event`, `committed`, `summary`.

BFF terminal events:

```text
event: result
data: {
  "run": { "id", "status", "token_input", "token_output", "cost_estimate" },
  "userMessage": {...}, "assistantMessage": {...},
  "changed": [{ "path", "op", "summary" }],
  "files": [{ "path", "version", "updated_at", "bytes" }],
  "model": { "id", "display_name", "provider", "model_id" },
  "project": {...}, "idempotent": false,
  "agent": {
    "studioRunId", "status": "succeeded", "stages", "verification",
    "recovered", "taskType", "summary", "mode", "modeLabel",
    "modeConfidence", "editsRemaining", "quotaCharged", "readOnly"
  }
}
event: done
data: { "runId", "status", "mode" }
```

Failure terminal events: `error` with `{ code, message, status }` then `done` with `{ status: "failed", code }` (or `cancelled` + `STUDIO_CANCELLED`). Raw provider 404 text is translated to a friendly workspace retry message.

### POST `/api/studio/chat/cancel`

Body: `{ "projectId", "taskId" }` where `taskId` is the idempotency key sent to chat. Cancels the engine task (`POST /api/v1/agent/task/{taskId}/cancel`). Returns `cancel_requested`, or `{ configured: false, engine: false }` when the fallback bridge is active.

### GET `/api/studio/health`

Returns `{ configured, engine: "python" | "typescript-fallback", status, checks }`. No secrets or engine internals are exposed.

### GET `/api/studio/workspace/[id]`

Proxies `GET /api/v1/workspace/{projectId}` (workspace status/revision/file count). When unconfigured returns `{ configured: false, workspace: null }`.

### GET `/api/studio/workspace/[id]/health`

Proxies `GET /api/v1/workspace/{projectId}/health` (sandbox/preview/git/dependencies status).

### POST `/api/studio/workspace/[id]/sync`

Body optional `{ files?, templateVersionId? }`. Loads canonical files (minus sensitive paths) if omitted and proxies `POST /api/v1/workspace/{projectId}/sync`.

### GET `/api/studio/files/[id]`

Metadata-only file listing from `GET /api/v1/files/{projectId}` (path/size/sha256; no content).

### POST `/api/studio/preview/[id]/session`

Body optional `{ viewport: "desktop" | "tablet" | "mobile" }`. Proxies engine preview session and rewrites the returned preview URL to `/api/studio/preview/{id}/render?token=...`. Falls back to the existing signed preview URL when the engine is unconfigured.

### GET `/api/studio/preview/[id]/render?token=...`

Token-gated opaque-origin preview proxy (no Clerk cookie required inside iframe). Returns HTML with `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'`. Invalid tokens return 401, missing workspace 404, upstream failures 502/503.

### POST `/api/studio/preview/[id]/refresh`

Proxies `POST /api/v1/preview/{projectId}/refresh`, rewrites URL to the BFF render path.

### POST `/api/studio/terminal/[id]/run`

Body `{ "command": "npm --version" | ["npm","--version"], "cwd"?, "timeoutMs"? }`. Proxies engine terminal endpoint after auth/ownership; engine command allowlist rejects chaining, shells, destructive commands and SSRF with HTTP 403. Returns `{ ok, exit_code, stdout, stderr, command, recovered, sandbox_status }`.

### POST `/api/studio/terminal/[id]/cancel`

Proxies `POST /api/v1/terminal/{projectId}/cancel`.

## 2. Python engine routes (`/api/v1/*`)

Authentication: `Authorization: Bearer <HS256 JWT>` signed with `STUDIO_ENGINE_JWT_SECRET`; required claims `org_id`, `user_id`; optional `project_id` (project-bound token), `session_id`, `is_admin`, `exp`. Admin endpoints require `is_admin: true`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness `{ status: "ok", service: "studio-engine", version }` |
| GET | `/health/ready` | Readiness with database/providers/sandbox checks (503 when DB not ready) |
| GET | `/metrics` | Prometheus exposition |
| POST | `/chat` | SSE chat/explain/review/auto flow (`files` optional sync) |
| POST | `/agent/task` | SSE full agent task with `files`, `mode`, `locked_mode`, `model_profile`, `edits_remaining`, `history`, `task_id` |
| GET | `/agent/task/{task_id}` | Persisted run status/stages/verification/tool summary |
| GET | `/agent/task/{task_id}/verification` | Persisted verification payload |
| POST | `/agent/task/{task_id}/cancel` | Cancel active/persisted task with org check |
| POST | `/agent/task/{task_id}/feedback` | Feedback rating `good` or `not_quite` |
| GET | `/workspace/{project_id}` | Workspace info |
| POST | `/workspace/{project_id}/sync` | Ensure/sync canonical workspace and index |
| GET | `/workspace/{project_id}/health` | Sandbox/preview/git/dependencies health |
| GET | `/files/{project_id}` | Metadata-only canonical file listing |
| GET | `/files/{project_id}/{path}` | Read a single canonical file (path/secret guarded; server-to-server use) |
| POST | `/preview/{project_id}/session` | Preview session + HMAC preview URL |
| POST | `/preview/{project_id}/refresh` | Refresh preview token |
| GET | `/preview/{project_id}/render?token=` | Sandboxed HTML preview render |
| POST | `/terminal/{project_id}/run` | Allowlisted sandbox command |
| POST | `/terminal/{project_id}/cancel` | Cancel terminal operation |
| POST | `/templates/{template_id}/index` | Admin template ZIP/files indexing (100% coverage check) |
| GET | `/templates/{template_id}/index/status` | Template index versions/coverage |
| GET | `/internal/profiles` | List LLM profiles (defaults auto-seeded) |
| POST | `/internal/profiles/sync` | Admin profile upsert (used by model admin hook) |

## 3. Error handling

- Engine auth errors return `401`/`403` with `{ error: { code, message } }`.
- Cross-project service tokens return `403 FORBIDDEN`.
- Validation errors return `400`/`422`; missing resources `404`.
- BFF maps engine failures to existing safe `ErrorCode` values (`SERVICE_UNAVAILABLE`, `AGENT_FAILED`, `SANDBOX_UNAVAILABLE`, `ENTITLEMENT_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`, etc.) and strips raw provider 404/internal details.
