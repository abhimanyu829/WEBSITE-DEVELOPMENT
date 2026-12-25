# User guide

1. **Sign in** with Clerk. Select or create an organization (workspace) — it is the tenant boundary.
2. **Pick a template** in Library. Clicking a card forks it into a project and opens the Studio.
3. **Prompt edits**: describe visual changes in plain English. Use the model selector (admin-approved models on your plan only). Ctrl/⌘+Enter sends. Every successful changing edit is versioned, costs one AI edit, and refreshes the preview.
4. **Preview**: desktop/tablet/mobile widths, refresh, or open a 15-minute signed preview link. Preview pages run in an opaque sandbox.
5. **Files & history**: inspect files and restore previous versions. Restores create new versions (history is never rewritten).
6. **Publish**: one-click deploy with verified snapshot. Deployment history allows promoting any ready deployment (rollback).
7. **Billing**: view plan, usage meters, invoices, upgrade via Razorpay (GST-inclusive INR). Failed payments show an inline retry.
8. **MCP**: create/revoke API keys, register external MCP servers, view recent audited calls.
9. **Domains / Team / Support / Settings**: connect custom domains, view members, open tickets, review workspace settings, export or delete workspace data (GDPR).
10. **Feedback**: mark AI edits Good edit / Not quite to improve model quality reports.

## Phases 14-24 user surfaces (additive)

The top navigation keeps all existing links and adds:

- **Credits** (`/dashboard/credits`): wallet breakdown (plan/purchased/promotional), available vs reserved, allocations, append-only ledger, reservations, redemptions and credit packages. Buying a pack uses real Razorpay checkout when configured; in demo mode it returns an explicit demo response without granting paid credits.
- **Rewards** (`/dashboard/rewards`): active public coupons, coupon validator and redemption history. Coupons apply during checkout: percentage/fixed coupons for one-time purchases, credits/free-trial coupons for subscriptions.
- **Referrals** (`/dashboard/referrals`): your referral link/code, copy button, click/conversion/reward stats, attributed workspaces, apply a friend's code to your workspace, recent conversions and reward statuses, and a dispute form.
- **Integrations** (`/dashboard/integrations`): provider catalog (active only with a real adapter; others show Coming soon), connect a provider via API key or OAuth, test/revoke connections, run provider actions with JSON input, build multi-step workflows and inspect recent events.
- **Deployments** (`/dashboard/deployments`): deploy a project via automatic routing or a specific provider/target, environment and notes, immutable revision history with build logs, rollback (creates a new deployment), and deployment targets/pools.
- **Managed domains & SSL** (`/dashboard/domains/managed`): add a domain to a project, see computed status (pending verification, DNS blocked, certificate pending, active or failed), ownership/DNS/certificate details with TXT/CNAME instructions, verify ownership, check DNS, create/complete ACME certificate, buy/check a domain via configured registrar.
- **Cloudflare security** (`/dashboard/domains/cloudflare`): connect zones, apply real security profiles (SSL, cache, security level, managed WAF, rate limiting, DNSSEC), sync zone data, review security events and analytics. Shows a clear notice when Cloudflare is not configured.
- **Notifications** (`/dashboard/notifications`): in-app inbox with mark-read and per-event in-app/email preferences.
- **Activity** (`/dashboard/activity`): audit trail filtered by event types, project and date range.
- **Features** (`/dashboard/features`): effective entitlements for your workspace including plan, limit, usage, remaining and policy source, with required plans shown when blocked.
- **Settings additions** (`/dashboard/settings`): project folders (create/rename/delete, move projects), dashboard widget visibility/size/order, workspace members and roles, and links to entitlements/managed domains/Cloudflare.

Blocked features return a clear upgrade/restriction message; integrations that
need missing credentials fail with an explicit configuration error instead of
simulating success. See `docs/phases-14-24-delivery.md` and
`docs/runbooks/` for operator procedures.

## Phases 25-35 Studio workspace (additive)

Open **Studio** (`/studio`) to see your projects and **Open Studio** for the full-stack AI workspace at `/studio/editor/[projectId]`. The classic editor remains at `/studio/[id]`.

- **Ask the agent**: describe a change (for example "Add a contact form to the home page"). The agent plans, edits in an isolated changeset, validates and reports a sanitized summary. No raw source code, file contents, diffs or raw terminal output are returned to you. Requests for source code are refused.
- **Approval levels**: visual changes (Level 1) and normal changes (Level 2) auto-commit after validation when policy allows; sensitive changes (Level 3: auth, payments, database, connectors, deployment, security) require your explicit approval; high-impact changes (Level 4) require platform-admin approval. Rejected changes leave the previous revision intact.
- **History & rollback**: `/studio/editor/[projectId]/history` lists committed revisions; rollback creates a new validated changeset/revision — history is never rewritten.
- **Preview**: `/preview` uses an isolated remote-browser stream. If the preview provider is not configured, you see a clear notice and retry button instead of an embedded app frame. Desktop/tablet/mobile viewports and input are supported when configured.
- **Changes**: `/changes` lists pending/recent changesets with validation and approval status (no file contents).
- **Integrations**: `/integrations` grants connectors/MCP servers/skills to the current session only. Account connections are not automatically available to the agent; tokens are never shown. Grants expire or revoke when the session ends.
- **Security**: `/security` shows session status, workspace status, risk score, active permission count, grant counts and recent session security events.
- **Settings**: `/settings` shows build configuration and manifest summary only; secrets are never displayed.
- **Deployments**: `/deployments` shows deployments for the project; rollbacks create a new deployment.

If a feature is not in your plan or is disabled by an admin, its route is hidden and direct access returns HTTP 403. Administrators can suspend an account or quarantine a workspace; data is preserved and restored only by an explicit admin action. See `docs/phases-25-35-delivery.md` for the full capability and external dependency matrix.
