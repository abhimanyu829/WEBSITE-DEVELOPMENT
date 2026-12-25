# Runbook: deployments, routing, rollback and infrastructure

## Signals
- Deployment fails or is rejected (`FEATURE_RESTRICTED`, maintenance active,
  deployment suspended, provider not configured, pool capacity exhausted).
- Need to roll back a release or take a deployment offline.
- Queue/capacity alerts in Admin -> Infrastructure.

## Routing model
- `deployment_providers` (priority ordered) and `infrastructure_server_pools`
  describe where builds run; `deployment_targets` optionally pin a workspace to
  a provider/pool.
- `orchestrateDeployment` checks, in order: deployment suspension, maintenance
  window, Phase 17 `deployments` feature policy, provider routing/capacity,
  then builds in the Phase 7 sandbox and stores an immutable deployment
  revision with build events.
- Vercel routing requires `VERCEL_TOKEN`; without it, selecting Vercel fails
  closed. Local platform provider works in demo.

## User actions
- Deploy: Dashboard -> Deployments -> choose project/provider/environment/target
  and notes. Responses are idempotent per key; each deploy creates a new
  immutable revision.
- Rollback: choose a prior deployment and optional reason. Rollback creates a
  new deployment from that snapshot and records a `deployment_rollbacks` row;
  history is never rewritten.
- View logs: select a deployment's Logs action (build events).

## Admin actions (elevated permission + reason)
- Suspend / lift suspension: Admin -> Deployments. Suspending blocks new builds
  for that deployment id.
- Provider pools/servers: Admin -> Infrastructure. Put a server or pool into
  maintenance, change pool capacity, update system alerts
  (open/acknowledged/resolved). Changes are audited.
- Maintenance windows: Admin -> Maintenance. Schedule or cancel a window; while
  active, deployment orchestration fails closed for new builds.
- Environment variable `DEFAULT_HOSTING_PROVIDER` / `DEFAULT_DEPLOY_PROVIDER`
  selects the default provider (`local` or `vercel`).

## Diagnosis
1. Admin -> Deployments: recent deployments, suspensions, rollbacks, incidents.
2. Admin -> Infrastructure: providers, pools, servers, regions, capacity
   records, alerts, incidents.
3. Check `deployment_build_events` for the failed deployment logs.

## Verification
- `phase14-24.test.ts` covers feature-gated deployment restriction via shared
  policy engine; service-level orchestration checks are in
  `apps/web/src/features/deployments/orchestrator.ts`.
- Live Vercel deployments require `VERCEL_TOKEN`.
