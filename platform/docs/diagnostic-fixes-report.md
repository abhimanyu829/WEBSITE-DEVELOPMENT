# Studio diagnostic fixes — implementation & verification report

Date: 2026-12-29

## Scope
Targeted corrections to the existing AI Coding Studio and autonomous harness based on the diagnostic report. No new parallel systems were introduced; the existing `/studio/[id]` workspace, `/api/editor/projects/[id]/edit/stream`, gateways, tools and persistence layers were wired rather than rebuilt.

## Implemented and tested

| Defect | Fix | Test evidence |
|---|---|---|
| Mislabeled local model (`deepseek-v4 flash` showing for `studio-local-v1`) | Runtime normalization in `BaseStore.listModelConfigs/getModelConfig` + idempotent migration `4722_fix_local_model_label.sql` (both migration mirrors) | Diagnostic test 10 (truthful API label even with bad DB row); migration mirror gate |
| Custom provider wrapper dropped native `tools`/`tool_calls` | `callCustomProviderWithUsage` forwards native tool schemas; OpenAI-compatible adapter forwards tool/assistant messages and parses `tool_calls`; System A and configured harness forward tools and parse native calls | Diagnostic tests 1, 2, 3, 5, 11; existing custom-provider tests |
| Built-in gateway never received tool schemas | `packages/ai/src/gateway.ts` forwards tools to OpenAI-compatible/Anthropic/Google and parses native tool calls | Typecheck/lint/build; existing `@getlayers/ai` tests |
| 1-shot loops / dropped tool result data | System A loops over read-only/inspection steps feeding real tool results/data back to the model before edit/verify; configured harness removed first-success cutoff, sends full 90-tool catalog, preserves tool result data, iterates until final | Diagnostic tests 1, 4, 5, 11 |
| Prompt injection risk from embedding untrusted context in system prompt | `buildSmallModelMessages` keeps instructions in system and untrusted project context/tool data in user/data blocks; Redacted/escaped context maintained | Diagnostic tests 1/5 assert system prompt excludes fixture HTML; existing security tests |
| `delete_file` dropped by legacy protocol | Added tool alias/parser/executor with path/secret/entry-page protections | Typecheck + existing protocol tests; create/update/delete path covered |
| 6k context cap | Context budget scales with model window up to 60k tokens (default 12k) | Existing code-intel tests + diagnostic loop tests |
| Index persistence dropped AST/graph/design/test/config fields | `indexProjectCode` persists full metadata fields | Diagnostic test 9 asserts AST/components persisted after rollback resync |
| Grep only first match per line | Literal grep enumerates all matches per line with column/total accounting | Existing code-intel tests + typecheck |
| Harness lock error left runs stuck `QUEUED` | Lock acquisition failure marks run `FAILED` and emits failure event; unified `workspace` lock key; `allowReuse` defaults false (explicit reuse/same run only) | Diagnostic test 11; editor lock test; existing harness tests |
| In-memory event sequence / stream 75s cutoff | Events serialized per run with fresh DB max sequence + retry; harness SSE is time-based up to 305s; run status SSE time-based 305s; edit stream maxDuration 300 | Code + typecheck/build; harness route/stream tests; long wall-clock >75s not slept in tests (see unverified) |
| UI SSE verification shape/live statuses/cancel | `verificationFlags` supports `previewOk/testsOk`; SSE stages/requirements displayed; Cancel run button wired to existing cancel endpoint; preview Refresh renews signed token | Typecheck/lint/build; UI browser not visually exercised (see unverified) |
| Non-transactional multi-file ops / lost version checks | `applyFileOperations` validates all ops first, checks optimistic file versions on update/delete, and compensating-rolls back on failure; `site.json` duplicate check fixed; template delete removes `template_versions` | Existing DB/store tests + typecheck; diagnostic multi-file test |
| Rollback skipped sandbox/index/knowledge/preview sync; per-user isolation | Rollback resyncs sandbox, code index, project knowledge; AI edit/legacy pipelines enforce editor workspace ownership after idempotent replay check; preview refresh route uses editor authorization | Diagnostic tests 7, 9; editor route tests |
| Preview CSP/assets dead route/stale token | `/preview/:id` inlines CSS/JS/mjs and rewrites assets to data URIs, links to signed subpages; added signed catch-all preview route (assets/subpages/safe MIME) and local sandbox preview route; CSP allows inline style/script + data images/fonts while keeping `connect-src 'none'`; UI refresh renews token | Diagnostic test 9 (root/subpage/asset/invalid token/refresh/rollback) |
| Archive binary drop + 100 vs 80 file limit | Static binaries preserved as data URIs; archive/local-validation/sandbox file limits unified to 80 | Archive tests updated + passing; diagnostic preview uses uploaded asset |
| Pixel white-ratio off-by-one | Corrected synthetic white sample count in `analyzeBackgroundCss` | Studio-agent/pixel tests passing |
| Verifier/smoke corpus mismatch | Smoke runner uses `buildPreviewTextCorpus` and verifier passes expected/forbidden texts into package/smoke test run | Existing rename/color tests + diagnostic tests |
| False success on no-op / missing component | Agent loop fails honestly (`NO_CHANGES_APPLIED`) when an action request changes no files unless explanation/already-present summary; failed exact patch feedback includes real error; missing component returns honest failure with no file/version changes | Diagnostic tests 4, 5, 6 |
| Quota/token honesty | Existing reservation/refund path kept; 0-change successes refund reserved quota; failed runs refund; no-change pipeline does not charge credits | Existing security/quota tests passing |
| Logger AsyncLocalStorage context | Web `logEvent` explicitly merges ALS request context (`requestId/orgId/userId/projectId/route`) with fields | Observability tests + full web logs verified carrying context |

## Test suite results (actual observed)

- Web: **41 files / 206 tests passed**, wall time **105.77 s** (includes new `studio-diagnostic-acceptance.test.ts` 11 tests, 49.07 s standalone).
- DB: 4 files / 20 tests passed.
- Studio agent: 15 tests passed. Studio code intel: 4 passed. Studio workspace: 11 passed. Sandbox: 28 passed. AI: 8 passed.
- `check-types`: 41/41 tasks passed (42.66 s).
- `lint`: 41/41 tasks passed (51.72 s).
- Production build with `ALLOW_DEMO_MODE=true`: passed (71.63 s; 25 static pages; new preview catch-all route compiled).
- Security invariants: 893 source files checked, passed.
- RLS gate: 306 public tables all ENABLE + FORCE, passed.
- Destructive SQL gate: 150 migration files scanned, passed.
- Migration mirror: 75 files each side, 0 name/content mismatches.

### Baseline vs final measurements (no fabricated values)

| Metric | Baseline (prior `agent-harness-evidence.json`) | Final (this run) |
|---|---|---|
| Web tests | 40 files / 195 tests | 41 files / 206 tests |
| Web wall time | 380.04 s (prior loaded run) | 105.77 s (fresh run; load differs, not a controlled benchmark) |
| DB / studio-agent / code-intel / workspace / sandbox tests | 20 / 15 / 4 / 11 / 28 | 20 / 15 / 4 / 11 / 28 (+ AI 8) |
| check-types / lint | 41/41, 41/41 | 41/41, 41/41 |
| Production build | passed | passed (71.63 s measured) |
| Security invariants | 890 files | 893 files |
| RLS tables | 306 | 306 |
| Destructive SQL scan | 148 files | 150 files |
| Migration mirror | 74 / 74 | 75 / 75 |

## Acceptance test coverage (new `studio-diagnostic-acceptance.test.ts`)

1. Footer black: native read_file → write_patch loop; asserts tool schemas forwarded, untrusted context outside system prompt, tool result data fed back.
2. Footer social icons: read/patch footer markup.
3. Multi-file footer color/text/icons: one request updates CSS + HTML in two files.
4. Navigation explanation: read-only investigation, honest no-change success with explanation.
5. Controlled error repair: failed exact patch error fed back, model repairs and verifies.
6. Missing component: honest failure, files/versions unchanged, no false success.
7. Concurrent user isolation: cross-user same-org edit forbidden before model call; same-project lock conflict; concurrent users' projects stay independent.
8. Cancellation/timeout: cancellation before commit yields `STUDIO_CANCELLED` with no changes; provider timeout falls back safely with audit.
9. Preview consistency: inline CSS/JS/mjs, signed subpage/asset serving, invalid token 401, fresh refresh token/version confirm, rollback file/index/preview resync.
10. Gateway failure + truthful label: 502 falls back cleanly without leaking provider body; misleading DB label normalized to `Studio Local Engine`.
11. Configured harness: full tool catalog count, native tool calls, tool result data preserved across turns, completion, and lock conflict persisted as `FAILED` (not `QUEUED`).

## Editor verification round (post-diagnostic)

Additional audit fixes applied and verified against real editor route handlers:

- **Session lifecycle**: concurrent layout/page renders no longer create duplicate sessions; the latest `TERMINATED` session is preserved so the toolbar shows the ended state and only the explicit "Start new session" action creates a replacement.
- **Integrations navigation**: `/integrations?tab=mcp|skills` now opens the requested tab and sidebar query links highlight correctly; disabled tabs fall back safely.
- **Skills panel**: non-admin editor owners now list approved/built-in skills through `/api/studio/skills?available=1` instead of the platform-admin-only endpoint that returned 403.
- **Classic Studio refresh**: successful edits refresh the Source/History/Tasks/Assets/Knowledge/Database tabs; legacy file-version restore resyncs sandbox, code index and project knowledge.
- **Per-user editor guard**: classic `/studio/[id]` and secondary `/studio/editor/[projectId]` server pages resolve through `requireEditorProject` (tenant + owner) and fail closed to forbidden/dashboard.
- **New integration test** `apps/web/src/features/__tests__/editor-surfaces-working.test.ts` (4 tests):
  - single session + concurrent resolution + terminated-state preservation + explicit new session;
  - integrations tab prop wiring + non-admin available skills endpoint;
  - classic Studio route workflow: load payload → SSE edit → source/search → requirements → knowledge → assets upload/content/delete → preview health/refresh → locks → version history restore → checkpoint diff/rollback → encrypted DB connection verify/revoke → migration → read query;
  - secondary editor APIs: sessions/status/grants → agent task + changeset summary → skills/prompts/connectors → preview & terminal fail-closed → terminate + explicit new session.

Final verification after this round: **42 web test files / 210 tests passed** (123.86 s), check-types 41/41, lint 41/41, production build passed (87.99 s), security invariants 893 files, RLS 306 tables, destructive SQL 150 files, migration mirror 75/75.

## Partial / unverified

- **Migration `4722_fix_local_model_label.sql` was not applied to production Supabase** (production data was not touched); runtime label normalization is active immediately and the migration is ready and mirrored for deployment.
- **Live external LLM providers, remote sandbox, Clerk sessions, external MCP/database/connectors** were not exercised against real external infrastructure. Native tool loops were exercised end-to-end through the real custom OpenAI-compatible adapter with a fake gateway stub; built-in provider tool forwarding is typechecked/linted/built but not live-called.
- **Long-duration SSE (>75 s)** was fixed by code inspection/typecheck/build and existing stream tests; no test waited 75–300 s of real wall time.
- **UI changes** (SSE shape, live stages/requirements, cancel button, token-renewing Refresh) were typechecked, linted and compiled in the production build; they were not manually clicked through in a browser this round.
- **Local deterministic engine** remains deterministic/rule-based rather than a general autonomous LLM; it now fails honestly for unsupported requests instead of claiming success. Full autonomy depends on a configured external tool-calling model.
- **Archive binaries** are preserved as `data:` URIs in the text file store for static template assets under 2 MB; very large media or storage-bucket binary uploads remain covered by the existing `project_assets` upload path.
