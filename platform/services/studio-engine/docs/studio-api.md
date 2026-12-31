# Composer preview

## Editor extensions

- Structured chat requests may reconnect via `Last-Event-ID` on the same authenticated project and idempotency key. Replay is process-local, up to 512 frames or 1 MiB per stream, ten minutes, 64 streams. An unavailable cursor returns 409 rather than rerunning an edit.
- `POST /api/v1/workspace/autonomy` reads the workspace ceiling with `project_id` and optionally writes `level` (1–5). The web proxy restricts changes to owners and administrators. Store engine data on a persistent volume. The engine is a trusted internal service, not a public access boundary.
- `POST /api/v1/agent/visual-edit` accepts a tag, literal text, prompt and optional `source_ref` such as `src/Nav.tsx:1`. Only unique, static matches are supported. Review before publication.
- `POST /api/v1/agent/complete` uses a bounded prefix and suffix, returning no suggestion when confidence is low.
- Terminal checks expose a short-lived `error_id` only when the engine locates a safe source file. Use `explain-error` or `fix-error` with the project and error ID. Fix returns a new draft, not a successful verification.
- Composer `interrupt` requires explicit confirmation of the exact candidate. Changes to the selection invalidate confirmation.

The Studio web route `POST /api/studio/agent/compose` accepts `projectId` and `prompt`. It authorizes the editor project and forwards the request to `POST /api/v1/agent/compose` using `project_id` and `prompt`. The project must already be synced to the engine.

The response contains `plan_id` and `files`, each with `path`, `diff`, and `hunk_count`. The deterministic planner supports create, write and exact patch operations. An empty list means no matching edits. Unsupported operations return 422. Large proposals return 413.

`POST /api/v1/agent/compose/{plan_id}/apply` accepts `selected_files`, optional `selected_hunks` and optional `base_hashes`. Drafts are single-use, process-local, scoped to user, organization and project, and expire after ten minutes. Run one engine worker. The web proxy `/api/studio/agent/compose/apply` supplies hashes and reserves one edit. It forwards verified content to the web project store. If publication fails, the proxy requests compensation via `/abort` within 120 seconds, guarded by revision and disk checks. This is not a distributed transaction. A crash, timeout or partial web-store failure requires checking both stores before retrying.

The engine stores backup references and SHA-256 content checkpoints in the run verification JSON, not new database columns. Backups live under the configured engine storage directory in `backups/<run>/<timestamp>`. Retention covers five successful backups per workspace. Failed backups require manual cleanup. No new Git history is created. File replacement is atomic per path; other writers outside Composer do not share its in-process lock.

Syntax checks run on a temporary copy. TypeScript, build and test checks require an operator-provisioned `studio-verifier:local` Docker image with the compiler, npm and compatible dependencies available offline. No image is pulled. Missing infrastructure blocks publication. HTML parsing is not full standards validation. Skipped checks are listed explicitly.