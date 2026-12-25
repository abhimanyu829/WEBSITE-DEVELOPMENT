# Phases 43+ Production Upgrade — verification evidence

## Scope applied

Additive production-upgrade work on top of immutable Phases 1–42:

- Migrations `4300`–`4305` (mirrored in `supabase/migrations` and `packages/db/supabase/migrations`)
  creating `sandbox_adapter_configs`, `sandbox_adapter_health_events`, `deployment_target_configs`,
  `deployment_target_config_events`, `deployment_target_selections`, `load_balancer_pool_configs`,
  `server_load_balancing_configs`, `server_load_events`, `load_balancing_decisions`,
  `load_balancer_alerts`, `org_subdomains`, `org_subdomain_events`, `slug_locks`,
  `cloudflare_tunnels`, `cloudflare_tunnel_routes`, `cloudflare_tunnel_dns_records`,
  `cloudflare_tunnel_health_events`, `cloudflare_tunnel_operations`, `reserved_subdomains`.
  Every new public table has RLS ENABLE + FORCE in the migration that creates it.
- Packages: `@getlayers/sandbox-adapters`, `@getlayers/deployment-targets`,
  `@getlayers/load-balancer`, `@getlayers/subdomains`, `@getlayers/cloudflare-tunnels`.
- Services: `apps/web/src/features/production-upgrade/*`.
- Admin APIs and pages under `/api/admin/deployment/*`, `/api/admin/domains/*`,
  `/admin/deployment/*`, `/admin/domains/subdomains`, `/admin/domains/cloudflare-tunnels`.
- Org endpoint `/api/orgs/[orgId]/subdomain`.
- Worker jobs and cron routes for adapter health, server health poll, tunnel health check,
  subdomain-tunnel sync and load balancer rebalance.
- `.env.example` additions for all required sandbox, Cloudflare and load-balancer env vars.

## Automated tests

Primary specification suite:
`apps/web/src/features/__tests__/production-upgrade.test.ts`

Covers:
- env presence-only projection and secret redaction; missing-env enable blocked (`PROVIDER_NOT_CONFIGURED` 409)
- E2B adapter contract with injected transport; fail-closed missing env and provider outage
- adapter enable/health/provision/destroy/default uniqueness/disable/audit/down exclusion
- checklist availability gating, history/audit persistence, unticked targets ignored
- free-tier plan gating (`FEATURE_RESTRICTED` 403), Pro size preference (large remote VM / small self-hosted)
- custom domain gate for free tier and time-limited Phase 17 workspace override
- all four load-balancing algorithms, health/capacity/maintenance filters, `CAPACITY_EXHAUSTED`, 80% capacity alert
- failover max 2 retries with failover decision records
- weighted 5-server distribution (100/50/25/25/10 → 5/2/1/1/1 over 10 selections)
- 100 concurrent deployment attempts across 5 servers, all succeed
- slug derivation, reserved names, `-2/-3` collisions, 50 concurrent unique allocations
- free subdomain change denial 403 structured, cross-tenant deny, locked subdomain admin change requires break-glass
- admin subdomain change with fake DNS manager updates CNAME + tunnel route and writes audit log
- token hashing only, mask strips hash, Cloudflare DNS manager fail closed without credentials
- SSRF origin allowlist / metadata / link-local / health-check URL validation
- tunnel provisioning CNAME `{tunnel-id}.cfargotunnel.com`, org/tunnel isolation, bulk provisioning
- free-tier end-to-end orchestrated deploy → fixed tunneled URL + CNAME + route + selection + decisions + audit
- Pro end-to-end orchestrated deploy → remote VM adapter provision/sync/command/preview + custom domain binding + SSL active; adapter toggle switches next deploy
- self-hosted server failure → automatic failover to healthy server, no lost deployment, failover audit/decisions
- Phase 33/35 global control (`project_suspension`) and legacy deployment feature gate block new routing
- additive permissions least-privilege behavior

Route authorization/redaction suite:
`apps/web/src/features/__tests__/production-upgrade-routes.test.ts`

Covers missing `domains.subdomain.manage` → 403, non-elevated target manage → 403,
sandbox provider admin endpoint never returns env secret values, cross-tenant org subdomain denial.

## Gates

Run from `platform/`:

- `pnpm check-types` — PASS (32/32 packages/apps)
- `pnpm lint` — PASS (32/32)
- `pnpm test` — PASS (61/61 tasks; web suite 26 files / 120 tests including 20 production-upgrade + 4 route authorization/redaction tests)
- `pnpm build:web` (demo env) — PASS (new admin pages and APIs compiled into the production build)
- `node scripts/security-invariants.mjs` — PASS (639 source files checked; env isolation + zero-any shared/db + RLS gate green)
- `node packages/db/scripts/check-rls.mjs` — PASS (262 public tables with ENABLE + FORCE RLS)
- `node scripts/check-destructive-sql.mjs` — PASS (98 migration files scanned; additive migrations only)
- Migration mirror parity — `4300`–`4305` identical in both migration directories

## Strict completeness audit follow-up

After the first pass, a line-by-line audit against the prompt closed these remaining gaps and added tests:

- Phase 28 agent terminal now resolves the Phase 43 sandbox adapter registry first and falls back to the direct runner config when no adapter is enabled/healthy (`terminalRuntimeHealth` test).
- Sandbox adapter health worker schedules `sandbox-adapter-health` every 60s independently of the 5-minute default interval in both in-process and BullMQ modes (`WORKER_SANDBOX_ADAPTER_HEALTH_INTERVAL_MS`).
- Cloudflare Tunnel routes push ingress configuration to the Zero Trust configuration API, create/update DNS CNAMEs, run a tunnel hostname health check before commit, and fail closed on any external failure. `deleteTunnelRoute` and admin subdomain changes also sync tunnel configuration.
- `cloudflared` process connector (`createCloudflaredProcessTransport`) passes tokens through child environment only and fails closed if the binary is unavailable; external daemon remains BLOCKED_BY_EXTERNAL_DEPENDENCY here.
- Additional projects resolve `{slug}-{projectSlug}.abhibhideveloper.tech` hostnames with collision suffixing.
- Failover writes user-visible `Retrying on alternate server...` build events/logs; pool capacity exhaustion records load-balancer + system alerts and admin UI shows predicted exhaustion/24h metric count; pool UI exposes max concurrent deployments and failover retries.
- Admin subdomains UI includes Recreate Tunnel; dashboard domains UI shows the locked fixed subdomain and paid-plan custom-domain upgrade message for free workspaces.
- Load balancer modules split into `algorithms/least-load.ts`, `algorithms/least-connections.ts`, `algorithms/weighted-round-robin.ts`, `algorithms/affinity.ts`; least_connections scores active deployments; migration 4302 uses `candidate_servers uuid[]` and nullable server_id for pool alerts; migration 4304 restricts origin target types to `self_hosted_server` / `remote_vm_sandbox` with uuid target ids.
- Break-glass validation now explicitly requires a second approver (dual approval) in addition to MFA and recorded reason.
- Tests added for terminal registry fallback, additional project hostnames, cross-tenant route helper, tunnel config sync, failure-under-load (100 concurrent with failover).

## External dependencies (not claimed live-verified)

Live E2B, Daytona, Modal, self-hosted gVisor, Cloudflare DNS/Tunnel daemon and real
self-hosted server agent calls are `BLOCKED_BY_EXTERNAL_DEPENDENCY`: credentials, network
endpoints and daemon processes are not configured in this workspace. All contracts are
tested with injected fake transports and fail closed when credentials or connectivity
are absent; the admin panel reports only env presence (Configured ✅ / Not configured ❌)
and never reveals secret values.
