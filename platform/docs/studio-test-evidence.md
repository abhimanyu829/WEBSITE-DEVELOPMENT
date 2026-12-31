# Studio Engine Test Evidence

Date: 2026-12-30 (local Windows workspace, Node v24.22.0, Python 3.15.0, pnpm 10.32.1 via corepack).

## 1. Python engine tests

Command:

```powershell
cd platform
$env:PYTHONPATH="services/studio-engine/src"
python -m pytest services/studio-engine/tests -q
```

Result:

```text
...........................................                              [100%]
43 passed in 31.08s
EXIT=0
```

Test files and coverage:

| File | Tests | Key verification |
|---|---|---|
| `tests/test_api_e2e.py` | 5 | Health 200/readiness, JWT auth/tamper/expiry/project binding, admin template index/status, workspace/files/preview/terminal/tenant boundaries, screenshot scenario (rename/color/header/chat/explain/about/click), task status/verification/feedback, metrics |
| `tests/test_classifier.py` | 3 | 50-case classifier accuracy ≥90%, mode locking/context boost, read-only allowlists |
| `tests/test_ingestion_retrieval.py` | 4 | 15-file ZIP 100% coverage, tree-sitter/AST symbols/chunks/edges, hybrid retrieval precision@5 ≥0.7, token budget/embedding determinism |
| `tests/test_repair_cancel_observability.py` | 4 | Repair retry then commit, cancellation prevents commit, redacted structured logs/Prometheus metrics, prompt-injection block + security event |
| `tests/test_sandbox_multitenant.py` | 10 | Workspace sync/git/incremental index, sandbox kill→recovery no raw 404, mid-session kill, 5 explicit multi-tenant tests + combined, 4-tier memory scoping |
| `tests/test_security.py` | 7 | Path policy, secret redaction, command allowlist, egress/prompt injection, patch/approval/size/mode limits, JSON tool protocol/planner, ZIP traversal/extension/bomb |
| `tests/test_security_threats.py` | 10 | Explicit threats 01-10: zip-slip, absolute/reserved/symlink, secret paths, log/secret redaction, shell/chaining, SSRF/IMDS, prompt injection, patch conflict/read-only/delete approval, zip bomb/extension, JWT tamper/expiry/project boundary |

Key assertions:

- Template indexing: 15 files, `indexing_coverage == 100.0`, 1536-dim embeddings, symbols, dependency edges, idempotent re-index.
- Retrieval: 10 queries, precision@5 ≥ 0.7, average latency below 0.8s, 40-component large project within 8000-token budget.
- Classifier: 50 cases, accuracy ≥ 0.9 (all 50 match in current implementation).
- Sandbox recovery: provider kill -> recovery event `provider_404` + `recovered`, new sandbox id, canonical resync, no `"404"` in logs/result.
- Screenshot scenario: rename `forma`→`abhibhi` across `index.html`/`site.json`; white background→black with pixel luminance < 40 and `pixel_check == passed`; header black pixel sample < 40; chat/explain no file changes; About section present; header click check passed.

## 2. Next.js BFF tests

New test file: `apps/web/src/features/__tests__/studio-engine-bff.test.ts`.

Command:

```powershell
corepack pnpm --filter @getlayers/web exec vitest run src/features/__tests__/studio-engine-bff.test.ts
```

Result: `1 passed (1)` file, `5 passed (5)` tests.

Assertions:

1. HS256 service JWT claims (`org_id`, `user_id`, `project_id`, `is_admin`, `exp`) and signature verified against shared secret; read-only auto chat doesn't edit/decrement quota and streams `mode_classified`/`token`/`result`.
2. Build edit: quota 5→4, engine file content fetched server-side, canonical file updated with version 2 and history, saved messages/generation/studio runs, SSE forwards stages/verification, no raw HTML in stream/result.
3. Exhausted quota: build returns HTTP 402 `ENTITLEMENT_REQUIRED` before any engine call; read-only auto chat at zero still returns 200 and does not consume quota.
4. Cross-user workspace access and terminal cross-owner call return 403 before contacting engine.
5. With engine env unset, `/api/studio/chat` delegates to the existing TypeScript stream (fallback bridge) and returns its response.

## 3. Live BFF → Python engine integration check

A one-off live integration check was run against a real local `uvicorn studio_engine.main:app` process on `127.0.0.1:8101` with an isolated SQLite database, local storage, local sandbox, and shared HS256 secret:

1. `/api/v1/health` returned HTTP 200 and `/api/v1/health/ready` returned `{"status":"ready","checks":{"database":{"status":"ok"},"providers":{"status":"ok","profiles":7},"sandbox":{"status":"ok","provider":"local"}}}`.
2. `POST /api/studio/chat` (BFF route) with prompt `Make the header black` in locked `build` mode called the real FastAPI `/api/v1/agent/task`, received streamed events, fetched the changed file server-side, committed it to the canonical `project_files` store (version 2, content containing `background: #000000`), and decremented `ai_edits` usage from 0 to 1.
3. Result event had `agent.mode = "build"`, `agent.quotaCharged = true`, and a finite `editsRemaining`; engine audit logs recorded `studio.task.completed` with `files_changed: ["index.html"]`.

The temporary integration test file was removed after the check; this verifies the real BFF-to-engine HTTP/SSE path end-to-end locally (not just mocked transport).

## 4. Full web regression suite

Command:

```powershell
corepack pnpm --filter @getlayers/web test
```

Result:

```text
Test Files  45 passed (45)
     Tests  234 passed (234)
  Duration  120.40s
```

Includes all existing Phase 1-52 and email control-plane tests plus the new BFF test file.

## 5. Type check, lint and production build

```powershell
corepack pnpm --filter @getlayers/web check-types
corepack pnpm --filter @getlayers/web lint
$env:ALLOW_DEMO_MODE="true"; corepack pnpm --filter @getlayers/web build
```

Results:

- `check-types`: exit 0, no errors.
- `lint`: exit 0, no warnings (`--max-warnings=0`).
- `build`: exit 0 (`✓ Compiled successfully`, TypeScript finished, all static pages generated including `/studio/[id]`). Note: the local build requires `ALLOW_DEMO_MODE=true` because the repository's existing env schema requires production secrets outside demo mode; this was not introduced by Studio changes.

## 6. Migration and security gates

```powershell
cd platform
fc.exe packages\db\supabase\migrations\4737_studio_engine.sql supabase\migrations\4737_studio_engine.sql
node packages/db/scripts/check-rls.mjs
node scripts/check-destructive-sql.mjs
```

Results:

- `fc`: no differences between migration mirrors.
- RLS gate: `✓ RLS gate passed: 334 public tables, all with explicit ENABLE + FORCE row level security.`
- Destructive SQL gate: `✓ Destructive SQL gate passed (166 migration file(s) scanned).`

## 7. Not verified in this environment

See `docs/studio-limitations.md` for the explicit boundary: live LLM provider keys, remote sandbox hosts, live PostgreSQL/pgvector migration application, Docker build, Playwright/Chromium screenshots, and Clerk-authenticated browser visual comparison were unavailable. All local tests use deterministic local profiles, local isolated sandbox, SQLite logical schema, and mocked engine transport at the BFF boundary.
