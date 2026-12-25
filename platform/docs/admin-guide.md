# Admin guide

Sign in with a platform-admin account (`profiles.is_platform_admin`, Clerk metadata `platform_admin`, or `PLATFORM_ADMIN_EMAILS`). Every mutation is written to `audit_logs`.

- **Templates** (`/admin/templates`): upload raw HTML, ZIP or public GitHub repo; verify build; edit metadata; publish/unpublish; feature; delete (blocked when projects use the template). ZIP/Git ingestion rejects zip-slip, symlinks, absolute/hidden paths, binary files, >100 files, >2 MB/file, >15 MB total.
- **AI models** (`/admin/models`): enable/disable, allowed plans, max tokens per run, rate/minute, system prompt, allowed tools, default model. Disabled/unavailable models fail explicitly.
- **Organizations** (`/admin/orgs`, alias `/admin/organizations`): manual plan override with reason/audit, suspend/resume.
- **Billing** (`/admin/billing`, DLQ deep link `/admin/billing/dlq`): subscriptions, webhook events, DLQ replay, Razorpay reconciliation.
- **Analytics** (`/admin/analytics`): model cost/quality, generation feedback, template fork/deploy/run metrics.
- **Audit** (`/admin/audit`): filter and CSV export of admin audit, MCP tool audit, usage events.
- **Support** (`/admin/support`): triage user tickets (priority/status).
- **Sandboxes / Providers** (`/admin/sandboxes`, `/admin/providers`): provider health, expired handle cleanup, deployment provider configuration.
- **Feature flags** (`/admin/flags`): deployments, mcp, premium_models, maintenance_mode, etc. Apply on next request without redeploy.

## Phases 14-24 control plane (additive)

The sidebar adds two new groups while keeping every existing link:

- **Monetization & policy**
  - **Plans & policies** (`/admin/plans`): versioned plans, per-plan feature policies, pricing history. Creating a version archives prior versions; existing subscribers stay pinned via `subscription_events`.
  - **Subscriptions** (`/admin/subscriptions`): effective plan per workspace, override source, pinned/latest version. Assign plan or clear override (elevated + reason). Extension plans (`starter`, `business`) are stored in `subscription_overrides` without touching `orgs.plan`.
  - **Features** (`/admin/features`): definitions, rollouts/kill switch (elevated), workspace/user overrides, revoke for user, policy snapshots, evaluation logs, and the feature simulator (runs the production evaluator; nothing persisted).
  - **Coupons** (`/admin/coupons`): campaigns, coupons, eligibility rules, redemptions; disable coupon / reverse redemption require elevation + reason.
  - **Referrals** (`/admin/referrals`): program settings, fraud queue decisions, disputes, reward reversal and cash payout marking (elevated + reason).
  - **Model pricing** (`/admin/pricing`): immutable pricing versions per model.
  - **Users & credits** (`/admin/users`): memberships, wallet balance and append-only ledger lookup, promotional credit grants and ledger reversal (elevated + reason).
  - **Approvals** (`/admin/approvals`): two-person approval requests; creator cannot decide their own request.
- **Operations**
  - **Connectors** (`/admin/connectors`): provider catalog/effective status, connections and revoke, health checks, jobs, usage.
  - **Infrastructure** (`/admin/infrastructure`): providers, pools, servers, regions, capacity, alerts, incidents; maintenance/capacity/alert changes require elevation + reason.
  - **Deployments** (`/admin/deployments`): deployment history, suspend/lift suspensions, rollbacks, incidents.
  - **Domains** (`/admin/domains`): registrars (status changes elevated + reason), registered/custom domains, registrations, certificates.
  - **Finance** (`/admin/finance`): date-ranged revenue report from persisted rows, CSV export of payments, reconciliation check and check+repair (repair elevated + reason, logged as intervention).
  - **Interventions** (`/admin/interventions`): immutable manual intervention log.
  - **Settings** (`/admin/settings`): system settings JSON updates (elevated + reason); support-access (impersonation) records are audit-only and never mint credentials.
  - **Maintenance** (`/admin/maintenance`): schedule/cancel maintenance windows that fail closed for new deployment builds.

Elevated permission: `PLATFORM_ELEVATED_ADMIN_EMAILS` (comma-separated emails),
Clerk `platform_admin_elevated === true` metadata claim, or the local demo admin.
Every mutation writes an audit record. See `docs/phases-14-24-delivery.md` for
the complete feature, workflow and runbook map.

## Phases 25-35 AI runtime & Security Operations Centre (additive)

The sidebar adds the **AI runtime & security** group (existing links unchanged):

- **Security operations** (`/admin/security`): live operational counts (active editor sessions, AI agents, terminal executions, workspaces, suspicious sessions, blocked commands, incidents, failed alerts), emergency global controls, suspended accounts, quarantined workspaces and recent incidents/blocked operations.
  - **Live sessions** (`/admin/security/live-sessions`): per-session risk, agent/workspace/terminal/preview status; actions **Terminate AI agent**, **Force logout**, **Isolate workspace** (recorded reason required; actions return per-subsystem propagation and SLA). Session detail `/admin/security/live-sessions/:id` shows timeline, permissions, grants, agent runs, tool calls, terminal requests and security events.
  - **Agent sessions** (`/admin/security/agent-sessions`), **Terminal inspector** (`/admin/security/terminal` + detail), **Command events**, **Threat detection**, **Alerts**, **Incidents** (+ detail with acknowledge/investigate/assign/contain/resolve/false-positive/reopen), **Blocked operations**, **Revocations** (per-subsystem propagation + verification + SLA), **Policies**, **Models**, **Tools**, **Connectors**, **Audit**, **Settings**.
  - **Alerts**: outbox subject `CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME`; incidents persist in DB when email provider is unconfigured; duplicate deliveries suppressed; bodies contain no secrets or source. Add recipients here.
- **Terminal policies** (`/admin/agents/terminal-policies` + new/edit): allowlisted executables/operations, cwd constraint, resource budgets, egress flag, approval requirement, priority; versioned/audited with reason.
- **Network egress** (`/admin/agents/network-policies`): default-deny policy with allowed domains, denied CIDRs and rate limit.
- **Agent skills** (`/admin/agents/skills`, `/pending`, detail): built-in and approved skills with manifest hash integrity; pending skills are non-executable; approve/reject requires reason.
- **Model routing** (`/admin/models/routing`): per-task category primary/fallback model, capabilities and privacy policies; incompatible fallbacks fail closed.
- **Approvals** (`/admin/approvals`): existing two-person approvals plus Level 4 changeset approvals (sanitized summaries only; no file contents).

Security permissions are resolved from elevated admin status (`PLATFORM_ELEVATED_ADMIN_EMAILS` or Clerk claim) or `SECURITY_ADMIN_EMAILS` / `security_permissions` metadata; every mutation requires a reason and is written to audit + `admin_security_interventions`. Break-glass source inspection requires verified MFA, time-limited 15 minutes, different second admin for enterprise, and is audited. See `docs/runbooks/ai-runtime-security.md` and `docs/phases-25-35-delivery.md`.
