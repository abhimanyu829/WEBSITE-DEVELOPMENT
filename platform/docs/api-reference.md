# API reference

All JSON endpoints return `{ "data": ... }` on success and `{ "error": { "code", "message", "details?" } }` on failure. Every response carries `x-request-id`.

## Health
- `GET /health` · `GET /health/live` · `GET /health/ready` (503 when dependency checks fail)
- `GET /api/health` (legacy shape)

## Identity & GDPR
- `POST /api/webhooks/clerk` — Svix-verified, 9 event types, idempotent
- `GET /api/gdpr/export` — workspace data export (JSON attachment)
- `POST /api/gdpr/delete` — `{ "confirm": "DELETE MY WORKSPACE" }`

## Templates
- `GET /api/templates?search=&category=`
- `POST /api/templates` (platform admin) — raw HTML, `source_zip_base64` (max 5 MB), or `source_git_url` (public GitHub repo)
- `PATCH /api/templates/:id`, `POST /api/templates/:id/publish`, `POST /api/templates/:id/reverify`, `DELETE /api/templates/:id`

## Projects & files
- `GET/POST /api/projects` — list / fork from template
- `GET/PATCH/DELETE /api/projects/:id`
- `POST /api/projects/:id/chat` — `{ prompt, modelConfigId?, idempotencyKey? }`
- `POST /api/projects/:id/deploy` — `{ provider?, idempotencyKey? }`
- `POST /api/projects/:id/rollback` — `{ deploymentId }`
- `GET /api/projects/:id/files[?path=]`, `POST /api/projects/:id/files/write`, `POST /api/projects/:id/files/operations`
- `GET /api/projects/:id/files/versions?path=`, `POST /api/projects/:id/files/rollback`, `POST /api/projects/:id/files/restore`
- `POST /api/projects/:id/feedback` — `{ runId, rating: "good"|"bad", comment? }`
- `POST /api/projects/:id/preview-url`

## Hosting
- `GET /sites/:projectId[?d=:deploymentId]` — CSP-sandboxed hosted snapshot
- `GET /preview/:projectId?org=&exp=&token=&uid=` — workspace-bound signed preview

## Billing
- `POST /api/billing/checkout` · `POST /api/billing/verify` · `POST /api/billing/demo-activate`
- `POST /api/billing/razorpay/webhook` — raw-body HMAC verification, event-id dedup, DLQ, reconciliation

## MCP
- Dashboard: `GET/POST /api/mcp/keys`, `DELETE /api/mcp/keys/:id`, `GET/POST /api/mcp/connections`, `DELETE /api/mcp/connections/:id`
- Gateway: `POST /api/internal/mcp/execute` (internal secret + user credential)
- Standalone MCP endpoint: `POST /mcp` on `apps/mcp`, `GET /health`

## Support, domains, admin, cron
- `GET/POST /api/support/tickets`, `PATCH /api/support/tickets/:id` (admin)
- `GET/POST /api/domains`, `POST/DELETE /api/domains/:id`
- `/api/admin/models`, `/api/admin/orgs/:id/plan|suspend`, `/api/admin/flags/:key`, `/api/admin/billing/reconcile`, `/api/admin/dlq/:id/replay`, `/api/admin/sandboxes/cleanup`
- `/api/cron/reconcile`, `/api/cron/reconcile-identity`, `/api/cron/retry-webhooks`, `/api/cron/sandbox-cleanup` (`CRON_SECRET`)

## Phases 14-24 extension APIs (additive)

All routes below return the standard `{ data }` / `{ error }` envelope. User
routes derive the workspace from the Clerk session; admin routes require
`requirePlatformAdmin`; destructive admin mutations additionally require
`requireElevatedAdmin` and a reason.

### Credits
- `GET /api/credits` - balances, wallets, allocations, ledger, reservations, packages, recent purchases
- `POST /api/credits/checkout` - `{ packageId }` real Razorpay order (demo returns `mode: "demo"` without granting credits)
- `POST /api/credits/verify` - Razorpay signature verification, idempotent fulfilment, invoice + audit

### Coupons
- `GET /api/coupons` - public coupons + org redemptions
- `POST /api/coupons/validate` - `{ code }` eligibility check with reason codes

### Referrals
- `GET/POST /api/referrals` - dashboard data / apply a referral code `{ code }`
- `POST /api/referrals/disputes` - `{ conversionId, reason }`
- `GET /r/:code` - public referral click redirect (hashed click metadata)

### Feature policy
- `GET /api/features` - effective entitlements for the workspace
- `POST /api/admin/features` - definitions, rollout/kill switch, workspace/user overrides, delete override, revoke for user, snapshot, `simulate` (production evaluator, nothing persisted)
- `GET/POST /api/admin/plans`, `POST /api/admin/plans/policies` - plan versions and per-plan feature policies
- `GET/POST /api/admin/subscriptions` - list subscriptions / assign plan or clear override (elevated + reason)

### Connectors
- `GET/POST /api/connectors` - provider catalog + connections / connect with API key (credential tested before storing)
- `POST /api/connectors/:id` - `action: "test" | "execute" | "revoke"` (`actionKey`, `input`, optional idempotency key)
- `POST /api/connectors/oauth/start`, `GET /api/connectors/oauth/callback` - OAuth state + PKCE
- `GET/POST /api/connectors/workflows`, `POST /api/connectors/workflows/:id/run`
- `POST /api/webhooks/connectors/:provider` - signed webhook ingestion (fails closed without secret/signature)

### Deployments, domains and Cloudflare
- `GET/POST /api/deployments`, `GET /api/deployments/:id`, `POST /api/deployments/rollback`, `GET/POST /api/deployments/targets`
- `GET/POST /api/domains/managed`, `POST/DELETE /api/domains/managed/:id` (`action: "verify" | "dns" | "acme_create" | "acme_complete"`)
- `GET /api/domains/availability?domain=`, `POST /api/domains/register` (registrar credentials required; fail closed)
- `GET /api/cloudflare`, `POST /api/cloudflare`, `POST /api/cloudflare/action` (`apply_profile` | `sync`)

### Activity, notifications and workspace
- `GET/POST /api/activity` - filtered audit trail
- `GET/POST /api/notifications`, `POST /api/notifications/preferences`
- `GET/PUT /api/dashboard/widgets`, `GET /api/dashboard`
- `GET/POST /api/folders`, `PATCH/DELETE /api/folders/:id`, `POST /api/folders/move`
- `GET/POST /api/workspace/members`, `GET/POST /api/workspace/roles`

### Admin operations (all audited)
- `GET/POST /api/admin/coupons` - campaigns, coupons, rules, disable/reverse redemption (elevated for destructive)
- `GET/POST /api/admin/referrals` - program, fraud decisions, disputes, rewards, cash payout (elevated for decisions/payouts/reversals)
- `GET/POST /api/admin/connectors` - provider status, connection revoke (elevated for revoke)
- `GET/POST /api/admin/infrastructure` - server/pool maintenance, capacity, alerts (elevated)
- `GET/POST /api/admin/deployments` - suspend/lift (elevated)
- `GET/POST /api/admin/domains` - domains, certificates, registrar status (elevated)
- `GET/POST /api/admin/finance` - report/reconcile; `repair: true` requires elevated + reason
- `GET/POST /api/admin/interventions` - immutable intervention log
- `GET/POST /api/admin/approvals`, `POST /api/admin/approvals/:id` - two-person approvals
- `GET/PUT /api/admin/settings` - system settings (PUT elevated + reason)
- `GET/POST /api/admin/maintenance` - schedule/cancel windows (elevated)
- `POST /api/admin/impersonation` - `start` / `end` audited support-access record (elevated; never mints credentials)
- `GET/POST /api/admin/credits` - balance/ledger lookup, grant promotional credits, reverse entry (elevated)
- `GET/POST /api/admin/models/pricing` - model pricing versions
- `GET /api/admin/users` - memberships, orgs and plan context

### Phases 25-35 editor, AI runtime and security APIs (additive)

#### Editor sessions and previews
- `GET/POST /api/editor/sessions` - list/create editor sessions (server-side state machine)
- `GET /api/editor/sessions/:id`, `GET /api/editor/sessions/:id/status`, `POST /api/editor/sessions/:id/reconnect`, `POST /api/editor/sessions/:id/terminate`
- `GET/POST /api/editor/sessions/:id/grants` - session-scoped connector/MCP/skill grants
- `GET /api/editor/projects/:id/manifest` - sanitized manifest summary
- `GET/POST /api/editor/preview/sessions`, `GET /api/editor/preview/sessions/:id`, `POST /api/editor/preview/sessions/:id/{input,viewport,refresh}`, `GET /api/editor/preview/stream/:sessionId?ticket=...` (opaque stream; fails closed without provider)

#### Agent tasks and changesets
- `GET/POST /api/editor/agent/tasks`, `GET /api/editor/agent/tasks/:id`, `POST /api/editor/agent/tasks/:id/{cancel,approve,reject,summary}` (approve/reject require Level 3 user or Level 4 admin)
- `GET /api/editor/changesets?projectId=`, `GET /api/editor/changesets/:id/summary`, `POST /api/editor/changesets/:id/{approve,reject,rollback}` (summaries contain counts/status only, never source)
- `POST /api/editor/skills/request` - request admin approval for a custom skill manifest

#### Terminal
- `POST /api/editor/terminal/request` - structured `executable`+`args` only; rejects shell strings and policy violations; fails closed `TERMINAL_NOT_CONFIGURED` without remote runner
- `GET /api/editor/terminal/:requestId`, `POST /api/editor/terminal/:requestId/{approve,cancel}`

#### Admin AI runtime & security (audited; security permissions D.10)
- `GET/POST /api/admin/models/routes` - per-task model routing, fallback and privacy policy
- `GET/POST /api/admin/agents/terminal-policies`, `PATCH /api/admin/agents/terminal-policies/:id`
- `GET/POST /api/admin/agents/network-policies`
- `GET/POST /api/admin/agents/skills`, `PATCH /api/admin/agents/skills/:id`, `GET /api/admin/agents/skills/pending`
- `GET /api/admin/security/{overview,live-sessions,live-sessions/:id,incidents,incidents/:id,alerts,blocked-operations,revocations,terminal,audit,settings,policies,changesets,source,break-glass}` and corresponding mutations:
  - `POST /api/admin/security/sessions/:id/{terminate,force-logout,isolate}`
  - `POST/DELETE /api/admin/security/users/:id/suspend` (reversible; resume requires reason)
  - `GET/POST /api/admin/security/global-controls` (kill switches; reason required)
  - `POST /api/admin/security/incidents/:incidentId` (acknowledge/investigate/assign/contain/resolve/false_positive/reopen)
  - `POST /api/admin/security/alerts` (deliver queued red alerts / upsert recipient)
  - `POST /api/admin/security/settings` (risk thresholds, response rules, policy settings)
  - `POST /api/admin/security/policies` (terminal profiles create/update)
  - `POST /api/admin/security/changesets/:id` (Level 4 admin approve/reject)
  - `POST /api/admin/security/break-glass` (request requires MFA; approve requires different admin; enterprise dual approval; 15-min expiry)
  - `POST /api/admin/security/source` (approved break-glass source inspection only)
- `GET/POST /api/cron/{security-alerts,preview-cleanup,termination-verify}` - cron-protected worker endpoints
