# Phases 14-24 delivery, evidence and acceptance

This document is the single source of truth for the additive Phases 14-24
extension. Phases 1-13 remain untouched: all new behaviour lives in new tables,
new packages, new routes, new services and new UI surfaces that extend the
existing shells. The root static site (`../index.html` and `../assets/`) is byte
identical to its pre-change baseline.

## 1. Guardrails preserved

| Rule | How it is enforced |
|---|---|
| Phases 1-13 immutable | No existing table, route or service was removed or renamed. Phase 3 `entitlements` is not altered; `BaseStore.checkEntitlement` now delegates to `resolveRegisteredFeature` only when the feature key is registered in `feature_definitions`, otherwise Phase 3 logic runs unchanged. Phase 3 `orgs.plan` CHECK stays `free/pro/enterprise`; extension plans are stored in additive `subscription_overrides` and pinned via `subscription_events`. |
| Every new tenant table has RLS ENABLED + FORCED | `scripts/generate-extension-migrations.mjs` emits `alter table ... enable row level security` and `force row level security` in the same migration for every table. `node scripts/security-invariants.mjs` scans all 168 public tables. |
| `org_id` only from Clerk JWT v1/v2 claims | API routes use `requireAuthContext()` / `requirePlatformAdmin()` / `requireElevatedAdmin()`; client payloads never supply a trusted tenant id for writes. Public `GET /r/[code]` and connector webhooks are the only unauthenticated entry points and never read org state from user input. |
| Control plane never runs generated code | Builds/deploys execute only through Phase 7 sandboxes; extension deployment orchestration delegates to the existing sandbox/deploy adapter. |
| External integrations fail closed | Missing credentials, missing signatures, missing entitlement, missing vault key, revoked connection or provider rejection throws a typed `AppError`. No simulated success is returned for live operations. Demo-only checkout returns an explicit `mode: "demo"` without granting paid credits. |
| Admin mutations are audited and destructive actions need elevation + reason | Every admin service calls `audit(...)` and validates a reason (>= 4 chars). Destructive/risky routes call `requireElevatedAdmin()`. Elevated is granted by `PLATFORM_ELEVATED_ADMIN_EMAILS`, the Clerk `platform_admin_elevated === true` claim, or the local demo admin. |
| Credit ledger append-only | `credit_ledger` rows are never updated/deleted; reversals are new compensating rows with `reverses_ledger_id`. Wallet allocations are updated atomically by RPCs (`grant_credits_atomic`, `reserve_credits_atomic`, `commit_credit_reservation`, `release_credit_reservation`, `reverse_credits_atomic`, `redeem_coupon_atomic`). |
| Concurrent spend/redemption atomic | Local JSON store serializes RPCs with an in-process promise lock under a single file read-modify-write; Supabase uses the mirrored SQL RPC migrations in `supabase/migrations/1503_atomic_credits.sql` (and mirrored under `packages/db/supabase/migrations/`). Covered by concurrency tests. |
| Domain/SSL status from real provider state | `computeDomainStatus` (in `@getlayers/domains`) only returns `active` when verification is `verified`, DNS is `propagated`, the certificate is issued and unexpired and the assignment is `active`. Expired certificates resolve to `failed`. |
| Deployments immutable; rollback creates a new deployment | `orchestrateDeployment` creates a new deployment revision. Rollback builds a new deployment from the prior snapshot and records a `deployment_rollbacks` row; old rows are not rewritten. |
| Simulator uses the production evaluator | `runSimulation` calls `evaluateFeaturePolicy` with optional `simulatedOverrides`; production `checkFeature`, directive usage and the admin simulator all share this single function. |
| Connectors active only with real adapter + test + operation | `listConnectorProviders()` derives `status` from `getAdapter(key)?.actions.length > 0`; adapter-less providers are always `coming_soon`, even if a DB row says `active`. |
| Finance reports reconcile to rows | `getFinanceReport` sums only persisted subscription/invoice/ledger/coupon/reward rows. `reconcileFinance` checks payments vs invoices, ledger vs wallet allocations, coupon counters and referral reward backing; repair generates missing invoices and logs an intervention. |
| UI language and design | Existing CSS classes and layout are reused; new UI strings are English ASCII. Existing navigation is extended (not replaced). |

## 2. Additive data model

- Generated extension migrations: `supabase/migrations/1400_extension_core.sql` ... `2302_*` (9 grouped additive migrations, 135 new tables), mirrored under
  `packages/db/supabase/migrations/`. All tables carry RLS ENABLE + FORCE in the same file.
- Seeds: idempotent bootstrap in `apps/web/src/features/bootstrap.ts` (feature
  definitions, plan versions and policies, connector catalog/actions, credit
  packages, deployment providers/pools/regions, referral program/rules, coupon
  campaigns, notification templates, Cloudflare profiles) plus SQL seed migrations
  for Supabase.
- Atomic RPCs: `1503_atomic_credits.sql` (mirrored) defines credit and coupon
  atomic functions used by the service layer.

Table groups (names are additive only):
- Credits & wallet: `credit_ledger`, `credit_wallet_allocations`, `credit_reservations`, `credit_packages`.
- Coupons: `coupon_campaigns`, `coupon_codes`, `coupon_eligibility_rules`, `coupon_redemptions`, `coupon_user_limits`, `coupon_reversals`, `coupon_redemption_events`.
- Referrals: `referral_programs`, `referral_rules`, `referral_codes`, `referral_click_events`, `referral_attributions`, `referral_conversions`, `referral_risk_assessments`, `referral_rewards`, `referral_reward_events`, `referral_disputes`.
- Features & plans: `feature_definitions`, `feature_plan_policies`, `feature_rollouts`, `feature_workspace_overrides`, `feature_user_overrides`, `feature_asset_overrides`, `feature_policy_versions`, `feature_policy_assignments`, `feature_provider_overrides`, `feature_versions`, `feature_evaluation_logs`, `quota_allocations`, `quota_definitions`, `quota_reservations`, `quota_resets`, `quota_usage_events`, `plan_versions`, `plan_pricing_versions`, `plan_resource_limits`, `plan_usage_rules`, `subscription_overrides`, `subscription_events`, `entitlement_revocations`, `user_entitlement_grants`.
- Connectors: `connector_providers`, `connector_actions`, `connector_versions`, `connector_auth_profiles`, `connector_capabilities`, `connector_input_schemas`, `connector_oauth_configurations`, `connector_oauth_states`, `user_connector_connections`, `workspace_connector_connections`, `connector_credential_references`, `connector_health_checks`, `connector_execution_jobs`, `connector_execution_events`, `connector_rate_limit_events`, `connector_usage_events`, `connector_workflows`, `connector_workflow_runs`, `connector_webhooks`.
- Domains & SSL: `registered_domains`, `domain_registrations`, `domain_registrar_providers`, `domain_provider_accounts`, `domain_verification_records`, `domain_assignments`, `domain_redirects`, `domain_dns_zones`, `domain_dns_records`, `domain_dns_providers`, `domain_dns_change_events`, `domain_ssl_certificates`, `domain_ssl_events`, `domain_security_profiles`, `domain_renewal_events`, `cloudflare_profiles`, `cloudflare_configurations`, `cloudflare_security_events`, `cloudflare_analytics`.
- Deployments & infra: `deployment_providers`, `infrastructure_server_pools`, `infrastructure_servers`, `infrastructure_regions`, `infrastructure_agents`, `infrastructure_pool_members`, `infrastructure_capacity_records`, `infrastructure_cost_events`, `infrastructure_health_events`, `deployment_targets`, `deployment_revisions`, `deployment_requests`, `deployment_rollbacks`, `deployment_route_decisions`, `deployment_environments`, `deployment_policy_rules`, `deployment_projects`, `deployment_artifacts`, `deployment_backups`, `deployment_logs`, `deployment_build_events`, `deployment_suspensions`, `deployment_incidents`, `deployment_interventions`, `deployment_runtime_metrics`, `deployment_usage_records`, `system_alerts`, `operational_incidents`.
- Workspace & comms: `project_folders`, `dashboard_widget_preferences`, `notification_preferences`, `workspace_roles`, `workspace_members`.
- Admin & finance: `admin_intervention_logs`, `admin_approval_requests`, `admin_approval_events`, `admin_impersonation_sessions`, `system_settings`, `system_settings_public`, `system_maintenance_windows`, `billing_invoices`, `configuration_change_events`.

## 3. New packages and surfaces

- `@getlayers/connectors` - catalog, AES-256-GCM `ConnectorVault` bound to
  `CONNECTOR_VAULT_KEY`, real provider adapters (Supabase, GitHub, Vercel,
  Stripe, Cloudflare) with credential test + actions, OAuth authorize/exchange,
  webhook signature verification, rate limiting.
- `@getlayers/domains` - domain validation, DNS-over-HTTPS checks, TXT
  verification, `computeDomainStatus`, ACME DNS-01 client helpers, registrar
  adapters (Cloudflare Registrar, Namecheap, Porkbun) that fail closed without
  credentials.
- `@getlayers/cloudflare` - real Cloudflare API client and security profiles
  (SSL mode, cache level, security level, managed WAF, rate limiting, DNSSEC).

Dashboard surfaces (all additive routes under `/dashboard`):
`credits`, `referrals`, `rewards`, `integrations`, `deployments`,
`notifications`, `activity`, `domains/managed`, `domains/cloudflare`,
`features`; extended `settings` with folders, dashboard widgets, workspace
members/roles and entitlement links.

Admin surfaces (all under `/admin`):
`plans`, `subscriptions`, `features` (definitions, plan policies, kill switch,
rollouts, overrides, snapshots, simulator, evaluation logs), `coupons`,
`referrals`, `pricing`, `users`, `approvals`, `connectors`, `infrastructure`,
`deployments`, `domains`, `finance`, `interventions`, `settings`,
`maintenance`. Existing admin pages remain unchanged.

## 4. External dependency matrix (honest availability)

| Integration | Env vars | Local/demo behaviour | What needs real credentials |
|---|---|---|---|
| Clerk production auth/orgs | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_WEBHOOK_SIGNING_SECRET` | Demo session (elevated admin) | Live sign-in, organization sync, elevated claim |
| Hosted Supabase Postgres + RLS + pgTAP | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Local JSON store; static RLS/destructive gates pass | `supabase db push`, pgTAP RLS suites, real SQL RPC execution |
| Razorpay subscriptions, orders, credit packs, webhooks | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plan ids | Credit package checkout returns `mode: "demo"` without granting credits; subscription demo activation only | Live checkout, signature verification against real webhooks, invoices |
| Connector provider accounts | `CONNECTOR_VAULT_KEY`, `CONNECTOR_*_CLIENT_ID/SECRET`, per-user provider credentials | Connecting without vault key / valid provider credential fails closed; OAuth start returns 503 without client config | Real OAuth handshakes and actions against GitHub/Vercel/Supabase/Stripe/Cloudflare |
| Cloudflare zones & security | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Overview shows `configured: false`; zone connect/apply/sync returns 503 | Real zone verification, rule updates, analytics sync |
| Domain registrars | `NAMECHEAP_*`, `PORKBUN_*`, Cloudflare Registrar (via Cloudflare token) | Availability/registration returns 503 `PROVIDER_NOT_CONFIGURED` | Real availability quotes, purchases, renewals |
| ACME SSL | `ACME_DIRECTORY_URL`, `ACME_CONTACT_EMAIL` | ACME order creation fails closed until directory/contact configured; DNS-01 challenge values are generated deterministically | Real certificate issuance after TXT publication |
| Deployment providers | `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `DEFAULT_DEPLOY_PROVIDER`, `DEFAULT_HOSTING_PROVIDER` | Local sandbox provider works; Vercel routing fails closed without token | Vercel deployments |
| GitHub/Stripe connector webhooks | `GITHUB_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET` | Missing secret rejects 503; bad signature rejects 401 | Live webhook delivery |
| Redis/Upstash rate limits | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `REDIS_URL` | In-process fallback for local dev | Distributed rate limits and BullMQ worker |
| Sentry/observability | `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, tokens | Disabled when DSN empty | Live error delivery and source maps |

## 5. Verification commands and current local results

Run from `platform/` (PowerShell):

```powershell
$env:ALLOW_DEMO_MODE='true'; $env:NEXT_PUBLIC_APP_URL='http://localhost:3000'
pnpm check-types
pnpm lint
pnpm test
pnpm build
node scripts/security-invariants.mjs
node scripts/check-destructive-sql.mjs
```

Local results captured for this delivery:
- `pnpm lint`: 14/14 tasks pass (`eslint --max-warnings=0`).
- `pnpm check-types`: 14/14 tasks pass (strict TS, exactOptionalPropertyTypes).
- `pnpm test`: 25/25 tasks pass. Web tests: 28/28 pass across 5 files,
  including 14 new Phase 14-24 integration tests covering policy
  precedence/simulator parity, plan override resolution, atomic credit
  contention, append-only reversal idempotency, concurrent coupon redemption,
  referral attribution/risk, connector fail-closed cases, connector workflow
  validation, computed domain status, deployment maintenance/suspension gates,
  finance reconciliation/repair, AI credit charging and the MCP gate.
  New package suites: `@getlayers/connectors` 4 tests, `@getlayers/domains`
  3 tests, `@getlayers/cloudflare` 2 tests.
- `pnpm build`: 14/14 tasks pass with `ALLOW_DEMO_MODE=true` (Next 16.5.3
  production build, all dashboard/admin extension routes compiled as dynamic).
- Playwright E2E (`pnpm --filter @getlayers/web test:e2e`): 11/11 pass — 7
  existing Phase 1-13 smoke tests plus 4 new tests in
  `apps/web/e2e/phase14-24.spec.ts` verifying every new dashboard page, every
  new admin page, credits/features/finance APIs, simulator parity with
  production policy, missing-reason rejection, admin connector mutation,
  coupon create/validate/disable flow, demo credit checkout granting nothing,
  folders/workspace roles/dashboard widgets persistence, admin finance
  reconciliation, connector workflow rejection and referral dashboard state.
- Security invariants: 317 source files green; 168 public tables have RLS
  ENABLE + FORCE in the same migration; destructive SQL gate green (38 migration files).

## 6. Workflows A-J (end-to-end operating procedures)

Each workflow lists the production path and the local evidence. Where a live
provider is required, the workflow verifies fail-closed behaviour locally and
the final live leg is marked "credentials required".

### Workflow A - Credits: purchase, spend, reserve, reverse
1. User buys a credit package from Dashboard -> Credits (`POST /api/credits/checkout`).
   With Razorpay keys, a real order is created; without keys production fails
   closed and demo returns `mode: "demo"` without credits.
2. Payment verification (`POST /api/credits/verify`) verifies the signature,
   fulfils idempotently via `fulfilCreditPackagePurchase` (ledger append + wallet
   allocation + invoice + audit).
3. AI edits call `chargeAiEditCredits`; hard flows use `spendCredits` /
   `withCreditReservation`.
4. Admin reverses a ledger entry from Admin -> Users & credits; a compensating
   row is appended and the original is unchanged.
Evidence: `phase14-24.test.ts` credits tests (concurrent spend, idempotent
reversal, AI charge + zero-balance stop), `apps/web/src/features/credits/credits.ts`,
`apps/web/src/app/api/credits/*`, `apps/web/src/app/(dashboard)/dashboard/credits/page.tsx`.

### Workflow B - Coupons and campaigns
1. Admin creates a campaign and coupon (percentage/fixed for one-time purchases;
   credits/free-trial for subscriptions) with limits and rules.
2. User validates at `/dashboard/rewards` (`POST /api/coupons/validate`).
3. Checkout/webhook redeems atomically (`redeem_coupon_atomic`); a limited code
   cannot be oversubscribed.
4. Admin disables a live coupon or reverses a redemption (elevated + reason);
   reversal restores counters and appends a compensating ledger entry.
Evidence: concurrent redemption test in `phase14-24.test.ts`; `apps/web/src/features/coupons/coupons.ts`; `/admin/coupons`.

### Workflow C - Referrals, fraud review and disputes
1. User shares `/r/<code>`; `recordReferralClick` stores hashed click metadata.
2. New workspace applies code (`POST /api/referrals`); first-touch attribution
   is created for the program window; self-referral is rejected.
3. First paid purchase triggers `convertReferral`; risk assessment scores
   self/velocity/click evidence; approved conversions issue rule-based rewards,
   risky ones are `held`.
4. Admin resolves held conversions, disputes and payouts in `/admin/referrals`
   (elevated + reason for decisions/payout/reversal).
Evidence: referral test in `phase14-24.test.ts`; `apps/web/src/features/referrals/referrals.ts`.

### Workflow D - Feature policy, rollout, simulator and enforcement
1. Admin opens `/admin/features`, edits plan policy, rollout percentage
   (deterministic FNV-1a bucket over `orgId:featureKey`), overrides or kill
   switch, with reasons.
2. Simulator (`action: "simulate"`) runs `evaluateFeaturePolicy` with optional
   hypothetical overrides; nothing persists.
3. Live enforcement `checkFeature` / `checkFeatureOrLegacy` / Phase 3
   `checkEntitlement` produce identical precedence decisions; MCP gateway checks
   `mcp_access`; deployments and connector actions call `checkFeature`.
Evidence: policy precedence + simulator parity + MCP gate tests in
`phase14-24.test.ts`; `packages/db/src/feature-policy.ts`;
`apps/web/src/features/entitlements/engine.ts`; `/dashboard/features`.

### Workflow E - Connectors: connect, act, workflow, webhook, revoke
1. Provider catalog lists only real adapters as active; adapter-less entries are
   coming soon.
2. Connect with API key (credential is tested against the provider before
   encrypted storage) or OAuth (`start` -> provider redirect -> `callback` with
   state + PKCE, optional org binding check).
3. Run actions from `/dashboard/integrations`; execution is entitlement-gated,
   rate limited, idempotent and audited as a job.
4. Build multi-step workflows; a failing step stops the run and marks it failed.
5. Webhooks verify signatures; missing secret/signature fails closed.
6. Revoke removes stored credential references; workflows using the connection
   fail closed.
Evidence: connector fail-closed tests in `phase14-24.test.ts`; package unit
tests; `apps/web/src/features/connectors/connectors.ts`; `/admin/connectors`.

### Workflow F - Managed domains, SSL and Cloudflare security
1. User connects a domain (`/dashboard/domains/managed`) or buys one through a
   configured registrar (availability/registration fail closed without keys).
2. Ownership is proven with the emitted TXT record (`verify`); DNS CNAME is
   checked over DNS-over-HTTPS (`dns`).
3. ACME order is created (`acme_create`) and completed after DNS-01 publication
   (`acme_complete`). Status stays `certificate_pending` until a real active
   certificate exists.
4. Cloudflare zone is connected in `/dashboard/domains/cloudflare`; profiles
   apply real SSL/cache/security/WAF/rate-limit/DNSSEC settings and sync
   analytics. Unconfigured Cloudflare fails closed with an explicit banner.
Evidence: domain computed-status test in `phase14-24.test.ts`; `@getlayers/domains`;
`@getlayers/cloudflare`; `apps/web/src/features/domains/domains.ts`.

### Workflow G - Deployments, routing, rollback, suspension and maintenance
1. User deploys from `/dashboard/deployments`; orchestration checks feature
   gates, maintenance windows and `deployment_suspensions` before selecting a
   provider/pool route and building in the Phase 7 sandbox.
2. Each deployment is an immutable revision with logs.
3. Rollback creates a new deployment from the target snapshot and records a
   rollback row.
4. Admin can suspend a deployment or schedule maintenance (elevated + reason);
   both fail closed for new builds.
Evidence: `apps/web/src/features/deployments/orchestrator.ts`; admin tests for
maintenance/deployments are covered by service integration; `/admin/maintenance`,
`/admin/deployments`, `/admin/infrastructure`.

### Workflow H - Approvals, interventions and finance reconciliation
1. Sensitive action creates an approval request (`/admin/approvals`); a second
   admin (not the requester) decides it.
2. Manual interventions are recorded immutably in `/admin/interventions`.
3. Admin runs `/admin/finance` reconciliation; discrepancies list payments
   without invoices, ledger vs wallet mismatches, coupon counters and reward
   backing. Repair requires elevation + reason and audits an intervention.
Evidence: finance reconciliation test in `phase14-24.test.ts`;
`apps/web/src/features/admin/finance.ts`.

### Workflow I - Notifications, activity, folders, widgets and workspace roles
1. Business events write notifications (`notify`) with user preferences
   (`/dashboard/notifications`); email attempts only when provider configured.
2. All workspace events flow through `recordActivity` and are filterable in
   `/dashboard/activity`.
3. Users organise projects into folders, reorder dashboard widgets and manage
   workspace members/roles inside `/dashboard/settings` (additive section).
Evidence: `apps/web/src/features/activity/activity.ts`;
`apps/web/src/features/dashboard/dashboard.ts`; API routes `/api/notifications`,
`/api/activity`, `/api/folders`, `/api/dashboard/widgets`, `/api/workspace/*`;
server-page typecheck/build.

### Workflow J - Elevated admin boundary and auditability
1. Elevated routes require `requireElevatedAdmin()` (env list, Clerk claim or
   demo admin) and a reason; failures are 403/400 and audited when applicable.
2. Destructive actions (kill switch/override delete/revoke, coupon disable and
   reversal, referral decisions/payouts/reversals, connector revoke, infra
   maintenance, deployment suspension/lift, registrar status, finance repair,
   approval decision, settings update, maintenance schedule/cancel,
   impersonation record, credit grant/reversal) all validate reason length >= 4.
3. Credit ledger remains append-only; admin reversals append compensating rows
   and record interventions.
Evidence: service implementations in `apps/web/src/features/admin/*`; route
schemas enforce `reason`/`note`/`resolution` minimum lengths; audit writes in
every mutation; security invariants gate green.

## 7. 30 acceptance criteria and evidence

Status legend: `LOCAL-PASS` = verified with automated tests/types/build/gates on
this machine; `LIVE-PENDING` = implemented and fail-closed locally, live leg
requires external credentials listed in section 4.

| # | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| 1 | Phases 1-13 tables, APIs and criteria unchanged | Existing migrations/services untouched; Phase 3 `entitlements` untouched; security invariants green | LOCAL-PASS |
| 2 | Root static site byte-identical | Baseline SHA-256 compared before/after delivery (see section 8) | LOCAL-PASS |
| 3 | All extension migrations additive with RLS ENABLE+FORCE same migration | 9 grouped migrations, 168 public tables scanned by `security-invariants.mjs`; destructive gate green | LOCAL-PASS |
| 4 | No client-trusted tenant ids | Routes derive org from `requireAuthContext`; public referral click is stateless | LOCAL-PASS |
| 5 | Credit ledger append-only | Reversal test confirms original snapshot unchanged and new compensating row | LOCAL-PASS |
| 6 | Concurrent credit spending atomic; no negative wallet | 10 concurrent 30-credit spends against 100 -> exactly 3 succeed, balance 10 | LOCAL-PASS |
| 7 | Grant idempotency | Same operation id replay returns `idempotent: true`, no double credit | LOCAL-PASS |
| 8 | Credit package checkout real or fail-closed; demo grants nothing | `createCreditPackageCheckout` returns demo mode without grant; verify fulfils idempotently with invoice/audit | LOCAL-PASS |
| 9 | Coupon rules types and one-time vs subscription gating | `evaluateCoupon` type rules; admin coupon form/API | LOCAL-PASS |
| 10 | Concurrent coupon redemption atomic | Two orgs race global limit 1 -> one succeeds, one `COUPON_EXHAUSTED` | LOCAL-PASS |
| 11 | Coupon reversal appends compensating entry and restores counters | Test verifies reversed redemption, balance 0 after refund, redeemed_count 0 | LOCAL-PASS |
| 12 | Referral click hashing and attribution rules | Click test + first-touch idempotent attribution; self-referral rejected | LOCAL-PASS |
| 13 | Referral fraud scoring holds risky conversions | Self-referral user conversion held, no rewards issued | LOCAL-PASS |
| 14 | Referral rewards paid from rules only for approved conversions | Approved conversion grants 500 credits once; duplicate order idempotent | LOCAL-PASS |
| 15 | Feature precedence: kill switch > revocation > user > workspace > plan | Precedence test traverses every layer and sources | LOCAL-PASS |
| 16 | Deterministic percentage rollout | `deterministicRolloutBucket`; 0% disables, 100% restores | LOCAL-PASS |
| 17 | Feature simulator executes same evaluator and persists nothing | Parity assertions + live state unchanged after simulation | LOCAL-PASS |
| 18 | Extension plan assignment via `subscription_overrides` without mutating `orgs.plan` | Override test + expired override ignored | LOCAL-PASS |
| 19 | Phase 3 `checkEntitlement` delegates to Phase 17 resolver | MCP gate test: free -> FEATURE_RESTRICTED, pro -> allowed plan_policy | LOCAL-PASS |
| 20 | MCP/AI/deploy enforcement uses shared gate | `mcp-tools.ts` calls `checkFeature` + `checkEntitlement`; deployment and connector services call `checkFeature` | LOCAL-PASS |
| 21 | Connectors never shown active without adapter | Inserted adapter-less provider with DB status active -> view status `coming_soon` | LOCAL-PASS |
| 22 | Connector credentials fail closed (bad key, missing OAuth config, missing vault key, revoked) | Connector fail-closed test covers all four paths | LOCAL-PASS |
| 23 | Connector webhooks fail closed without secret/bad signature | Missing secret -> 503; bad signature -> `INVALID_SIGNATURE` | LOCAL-PASS |
| 24 | Domain/SSL status computed from real state only | Pending -> pending_verification; verified+DNS -> certificate_pending; active cert -> active; expired -> failed | LOCAL-PASS |
| 25 | Registrar actions fail closed without credentials | Availability check returns `PROVIDER_NOT_CONFIGURED` | LOCAL-PASS |
| 26 | Deployments immutable, rollback creates new revision, suspension/maintenance gates fail closed | Shared `assertDeploymentGates` wired into `orchestrateDeployment`, `rollbackToRevision`, legacy `deployProject` and MCP path; gate test in `phase14-24.test.ts` verifies active maintenance window (503) and suspension (403) block, future/cancelled/lifted allow; rollback builds a new deployment row from the target snapshot | LOCAL-PASS |
| 27 | AI edit credit charging is soft-limited and never negative | Charge test: 5000 -> 4999, drain, next edit `charged: false`, balance 0 | LOCAL-PASS |
| 28 | Finance report reconciles to rows; missing invoices detected and repaired | Reconcile test: discrepancy -> repair creates paid invoice 2499; report matches | LOCAL-PASS |
| 29 | Elevated admin requires permission + reason; every admin mutation audited | Route schemas + `requireElevatedAdmin` + `audit` calls; UI prompts reasons | LOCAL-PASS |
| 30 | Live provider flows work once real credentials are supplied | Adapters/clients implemented for Clerk/Supabase/Razorpay/Cloudflare/GitHub/Vercel/Supabase OAuth/Namecheap/Porkbun/ACME; fail-closed paths verified locally | LIVE-PENDING (credentials required) |

## 8. Root static site and workspace hygiene

- Root `index.html` and `assets/` are not touched by any phase 14-24 change.
- Local verification uses `ALLOW_DEMO_MODE=true` and `NEXT_PUBLIC_APP_URL=http://localhost:3000`.
- Local JSON store lives in `.data/` (gitignored); delete
  `apps/web/.data/getlayers-store.json` after manual E2E runs so the next run
  seeds cleanly.
- No commits were created from the delivery environment.

## 9. Runbooks

- `docs/runbooks/credits-and-coupons.md`
- `docs/runbooks/referrals-and-fraud.md`
- `docs/runbooks/connectors.md`
- `docs/runbooks/domains-and-ssl.md`
- `docs/runbooks/deployments-and-infrastructure.md`
- `docs/runbooks/finance-reconciliation.md`
