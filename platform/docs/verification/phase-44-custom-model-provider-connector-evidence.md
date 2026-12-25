# Phase 44 — Custom Model Provider Connector Evidence

Environment: Windows, local demo/LocalStore mode (`LOCAL_DATA_FILE` temp file, no Supabase connection), no live third-party provider API keys.

## Tests added

- `packages/custom-model-providers/src/__tests__/adapter.test.ts` (17 tests):
  - mocked OpenAI-compatible `/models` 200 connection test; Authorization bearer header
  - 401 structured `PROVIDER_UNAUTHORIZED` with secret redaction
  - timeout → `PROVIDER_TIMEOUT`
  - transient 5xx retry up to `max_retries`
  - missing API key env var → `API_KEY_MISSING` without fetch
  - `/models` parsing and dedupe/sort
  - `/chat/completions` content, usage, tool calls
  - SSE streaming content, finish reason, streamed tool calls, usage
  - non-JSON response → `PROVIDER_BAD_RESPONSE`
  - `redactSecret`
  - SSRF: HTTPS remote / HTTP loopback allowed; HTTP remote, private IPs, cloud metadata, `.internal`/`.local`, IPv6 ULA, embedded credentials, query/fragment/non-http rejected
  - env checker presence-only and no exported value getter; no direct `process.env` in env module files
- `apps/web/src/features/__tests__/custom-model-providers.test.ts` (11 tests):
  - admin provider CRUD, default plan matrices, plan-policy updates, admin events + audit logs, no secret in DB/API projections
  - SSRF rejection (`VALIDATION_ERROR` / `EGRESS_DENIED`), enabling requires configured env var
  - connection test/model list/health events/redacted stored errors/enable-triggered health check/sweep/dashboard
  - resolver Pro/Plus/Enterprise allowed; Free `FEATURE_RESTRICTED` (403, feature/currentPlan/requiredPlans/upgradeUrl); BUSINESS alias; disabled/down fall through to Phase 6 (`null`); MODEL_NOT_ALLOWED gating; Studio custom models hidden for Free and down providers
  - custom usage success/error recording, cross-tenant isolation, Phase 6 fallback helper
  - streaming call through adapter
  - agent custom branch summary/tool calls and usage
  - `runAiEdit` fallback to seeded Phase 6 `getlayers` model on custom chat failure with `custom_provider.fallback` audit log and no user error
  - Free plan `runAiEdit` custom selection blocked with `FEATURE_RESTRICTED`
- `apps/web/src/features/__tests__/custom-model-providers-routes.test.ts` (3 tests):
  - non-platform-admin and missing `model.provider.manage` → 403 (`SECURITY_PERMISSION_REQUIRED`)
  - cron health sweep route
  - full admin route lifecycle create → list/detail no secrets → SSRF PATCH 403 → test connection → models fetch → plan policy validation/update → health dashboard → admin events/audit logs → delete

## Gates run

| Command | Result |
| --- | --- |
| `pnpm --filter @getlayers/custom-model-providers test` | 17/17 passed |
| `pnpm --filter @getlayers/web test -- src/features/__tests__/custom-model-providers.test.ts src/features/__tests__/custom-model-providers-routes.test.ts` | 14/14 passed |
| `pnpm check-types` | 33/33 tasks successful |
| `pnpm lint` | 33/33 tasks successful |
| `pnpm test` | 63/63 tasks successful; web 29 files / 139 tests passed (all existing Phase 1–42 suites included) |
| `ALLOW_DEMO_MODE=true pnpm build:web` | Compiled successfully; static page generation 12/12; route table includes the new admin provider pages and APIs |
| `node scripts/security-invariants.mjs` | passed: 679 source files checked, env isolation + zero-any + RLS ENABLE/FORCE gates green |
| `node packages/db/scripts/check-rls.mjs` | passed: 267 public tables, all with explicit ENABLE + FORCE row level security |
| `node scripts/check-destructive-sql.mjs` | passed: 102 migration file(s) scanned |
| migration mirror parity (`supabase/migrations` vs `packages/db/supabase/migrations`) | 4400 + 4401 hashes identical |

Note: `pnpm build:web` requires `ALLOW_DEMO_MODE=true` in this environment because `.env` leaves `MCP_INTERNAL_SECRET`, `PREVIEW_TOKEN_SECRET`, and `CRON_SECRET` blank; with those secrets unset the app correctly fails closed when `NODE_ENV=production`. No secret values were read, returned, or logged during verification.

## External dependency status

**BLOCKED_BY_EXTERNAL_DEPENDENCY**: live calls to Groq, Together AI, DeepSeek, xAI, Fireworks, Perplexity, Cerebras and Ollama cannot be verified here because no real provider API keys or external network endpoints are configured. All provider HTTP behavior is verified against mocked OpenAI-compatible `/models` and `/chat/completions` responses (including streaming, tool calls, 401, 5xx, timeout). The contracts use standard OpenAI-compatible paths and bearer auth; live verification should be run in an environment with the corresponding `.env` keys set.
