# Phase 44 — Custom Model Provider Connector

Additive implementation on top of the Phase 43+ production upgrade and Google/GitHub Clerk auth work. The existing Phase 6 model gateway (`packages/ai/src/gateway.ts`), its adapters, `ai_model_configs` and `/admin/models` pages are left untouched. A single conditional branch calls `resolveModelEndpoint()` before the Phase 6 gateway call and falls back to Phase 6 when a custom provider is disabled or unavailable.

## New tables (additive migrations `4400`, `4401`)

All five tables live in `supabase/migrations/4400_custom_model_providers.sql` (mirrored in `packages/db/supabase/migrations/`) and have RLS ENABLE + FORCE:

1. `custom_model_providers` — provider registry (key, display name, OpenAI-compatible base URL, env var **name**, models, capabilities, timeout/retries, health status).
2. `custom_provider_plan_policies` — per-provider per-plan gating (`free`, `starter`, `pro`, `plus`, `enterprise`, `business` alias), optional monthly request caps, max tokens per request and allowed model IDs.
3. `custom_provider_health_events` — `health_check`, `test_connection`, `model_list` outcomes with latency/HTTP status/error code.
4. `custom_provider_usage_events` — per-org usage/token/cost/latency/status records (org-scoped RLS).
5. `custom_provider_admin_events` — immutable admin action timeline (`created`, `updated`, `deleted`, `enabled`, `disabled`, `plan_policy_changed`, `test_connection_run`, `health_check_run`).

`4401_custom_provider_seeds.sql` registers feature key `studio.model.custom_provider` in `feature_definitions` / `feature_plan_policies` without modifying existing rows (`on conflict do nothing` / `where not exists`).

## Package `packages/custom-model-providers`

- `adapters/openai-compatible.ts` — OpenAI-compatible `/models` and `/chat/completions`, JSON + SSE streaming and tool-call parsing, hard timeout (default 60s), retries for transient failures, bearer key loaded from the named env var, secret redaction.
- `env/env-checker.ts` — presence-only env probe (`isConfigured`, `envPresence`). No exported value getter; never reads `process.env` directly (uses `readEnv` from `@getlayers/shared/env`).
- `registry/list-providers.ts`, `registry/resolve-provider.ts`, `registry/plan-policy.ts` — provider registry helpers, composite model IDs (`provider/model`, Studio selection `custom:provider/model`), and `resolveModelEndpoint()` with structured `FEATURE_RESTRICTED` errors carrying `feature`, `currentPlan`, `requiredPlans`, `upgradeUrl`.
- `connection/*` — test connection, list models, chat completion.
- `health/*` — health check runner and 60-second scheduler helper.
- `usage/record-usage.ts` — org-scoped usage recording and listing.
- `errors.ts` — typed `ProviderError` + `redactSecret`.

## Security controls

- **Secrets**: only the env var name is persisted. API responses expose `apiKeyEnvVar` plus `envConfigured` / `envStatus` presence booleans. Provider error bodies and messages pass through `redactSecret` before storage/return.
- **SSRF**: `validateProviderBaseUrl()` requires HTTPS for remote hosts; HTTP is allowed only for `localhost`, `127.0.0.1`, `::1`. Private RFC1918 ranges, loopback aliases, link-local, CGNAT, cloud metadata hosts (`169.254.169.254`, `metadata.google.internal`, `100.100.100.200`), `.internal`, `.local` and IPv6 ULA/link-local are rejected. Embedded credentials, query strings, fragments and non-HTTP schemes are rejected.
- **Rate limits**: runtime calls enforce a per-org/per-provider rate limit and record `rate_limited` usage events.
- **Audit**: every admin mutation writes both `custom_provider_admin_events` and `audit_logs` (`admin.custom_provider.<action>`). Test connection and health checks record both health events and audit entries.
- **Plan gating**: Free/Starter are blocked by default; Pro/Plus/Enterprise allowed. Studio lists only models allowed by both feature policy and provider plan policy. Free plan selection throws `FEATURE_RESTRICTED` with upgrade URL.
- **Fallback**: disabled/down custom providers resolve to `null` and use the frozen Phase 6 gateway; chat failures after resolution fall back to the Phase 6 model inside `runAiEdit` with an audit entry (`custom_provider.fallback`) and no user-facing error. Usage failure events are still recorded.

## Admin UI & APIs

- Pages: `/admin/models/providers`, `/admin/models/providers/new`, `/admin/models/providers/[providerKey]`, `/admin/models/providers/[providerKey]/models`, `/admin/models/providers/plan-policies`, `/admin/models/providers/health`.
- APIs: `GET/POST /api/admin/models/providers`, `GET/PATCH/DELETE /api/admin/models/providers/[providerKey]`, `POST /api/admin/models/providers/[providerKey]/test-connection`, `GET/POST /api/admin/models/providers/[providerKey]/models`, `GET/POST /api/admin/models/providers/plan-policies`, `GET /api/admin/models/providers/health`, `POST/GET /api/cron/custom-provider-health`.
- Permission: `model.provider.manage` added to `ALL_SECURITY_PERMISSIONS`. Non-admin and admins without the permission receive 403.
- Worker: `custom-provider-health` job runs every 60s (`WORKER_CUSTOM_PROVIDER_HEALTH_INTERVAL_MS`, default 60000) and calls `/api/cron/custom-provider-health`.

## Runtime integration points (minimal additive edits)

- `apps/web/src/features/agent/model.ts` — checks `resolveModelEndpoint()` via `runCustomProviderAgentModel()` before the Phase 6 model call; returns `null` on provider failure so the existing path runs.
- `apps/web/src/lib/services/ai-pipeline.ts` — resolves custom selection before `resolveModel()`, runs the custom edit completion with usage tracking, stores `null` FK in `generation_runs`/`chat_messages` for custom runs, and falls back to the seeded Phase 6 model on failure.
- `apps/web/src/app/api/projects/[id]/route.ts` — appends plan-allowed custom models to the Studio models response.

## Environment (`.env.example`)

`GROQ_API_KEY`, `TOGETHER_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `FIREWORKS_API_KEY`, `PERPLEXITY_API_KEY`, `CEREBRAS_API_KEY`, `OLLAMA_BASE_URL=http://localhost:11434/v1`, `OLLAMA_API_KEY` (dummy for local Ollama), plus `WORKER_CUSTOM_PROVIDER_HEALTH_INTERVAL_MS=60000`.

## Verification summary

- `packages/custom-model-providers`: 17 adapter/env/SSRF tests pass.
- `apps/web`: `custom-model-providers.test.ts` (11 tests) and `custom-model-providers-routes.test.ts` (3 tests) cover admin CRUD/audit events, secret redaction, SSRF, test connection, model fetch, enabling health check, plan gating, Studio listing, usage/tenant isolation, agent branch, Phase 6 fallback, non-admin 403, cron sweep.
- Live provider endpoints (Groq, Together, DeepSeek, xAI, Fireworks, Perplexity, Cerebras, Ollama) are **BLOCKED_BY_EXTERNAL_DEPENDENCY**: no real API keys are available in this environment. Verification uses a mocked OpenAI-compatible HTTP contract (in-process fetch mocks), not live provider networks.
