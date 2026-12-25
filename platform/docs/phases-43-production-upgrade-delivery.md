# Phases 43+ Studio Next-Level Production Upgrade — delivery, ledger and acceptance

This is the additive delivery ledger for the production deployment infrastructure upgrade
built on top of immutable Phases 1–42: remote VM sandbox adapter registry (E2B, Daytona,
Modal, self-hosted gVisor), admin-controlled deployment target checklist, explicit
multi-server load balancing (5–10 servers, four algorithms, failover), fixed free-tier
subdomains `{slug}.abhibhideveloper.tech`, Cloudflare Tunnel routing, paid-tier custom
domain gating and Phase 17 overrides.

All changes are strictly additive: new migrations `4300`–`4305`, new tables, five new
packages, new services/routes/admin pages/worker jobs/tests and docs. Earlier Phase 1–42
tables are not altered in place; existing `SandboxProvider`, `DeploymentProvider`,
`custom_domains`, Cloudflare client and deployment gates are extended through additive
delegation layers.

## 1. Phase ledger

| Phase | Scope | State | Evidence |
| --- | --- | --- | --- |
| 43.1 | Sandbox adapter registry (E2B, Daytona, Modal, self-hosted gVisor), env-var names only, presence-only admin view, health/provision/destroy checks, 60s worker job, Phase 28 terminal registry delegation | VERIFIED (unit/integration with injected fake transports); live provider calls BLOCKED_BY_EXTERNAL_DEPENDENCY (no provider credentials) | `packages/sandbox-adapters`, `apps/web/src/features/production-upgrade/sandbox-adapters.ts`, `features/terminal/terminal.ts`, `production-upgrade.test.ts`, `production-upgrade-routes.test.ts` |
| 43.2 | Admin deployment target checklist (`remote_vm` / `self_hosted`), availability-gated checkboxes, plan gating, history, read-only simulator | VERIFIED | `packages/deployment-targets`, `/admin/deployment/targets` (+ `/history`, `/simulate`), `/api/admin/deployment/targets`, tests |
| 43.3 | Multi-server load balancing: `least_load`, `least_connections`, `weighted_round_robin`, `affinity`; health/capacity filters; failover max 2 retries; user-visible retry events; 80% capacity + pool-exhausted alerts; drain/emergency break-glass; server admin UI with capacity trend/predicted exhaustion and pool settings | VERIFIED | `packages/load-balancer`, `servers.ts`, `/admin/deployment/servers` (+ `new`, `[serverId]`, `drain`), `/admin/deployment/load-balancing` (+ `decisions`), tests |
| 44 | Fixed subdomains `{slug}.abhibhideveloper.tech`: deterministic allocation, `-2/-3` collisions, reserved names, transactional slug locks, additional project `{slug}-{projectSlug}` hostnames, free-tier lock + structured 403, admin change/unlock/recreate tunnel with audit and DNS/tunnel sync | VERIFIED | `packages/subdomains`, `org-subdomains.ts`, `subdomains.ts`, `/api/orgs/[orgId]/subdomain`, `/admin/domains/subdomains`, tests |
| 45 | Cloudflare Tunnel: CNAME `{tunnel-id}.cfargotunnel.com`, Zero Trust ingress configuration sync, route manager, SSRF origin allowlist, tunnel hostname health check, token SHA-256 hash only, fallback config, reconnect/rotate break-glass, bulk provision, health worker, cloudflared process connector | VERIFIED (mocked Cloudflare APIs + injected transports); live Cloudflare API/tunnel daemon BLOCKED_BY_EXTERNAL_DEPENDENCY (no Cloudflare credentials/daemon) | `packages/cloudflare-tunnels`, `tunnels.ts`, `/admin/domains/cloudflare-tunnels`, `/api/admin/domains/cloudflare-tunnels`, tests |
| 46 | Paid-tier custom domain gate (`deployment.custom_domain`) with `FEATURE_RESTRICTED` 403 + upgrade path, time-limited Phase 17 workspace override, free-subdomain/upgrade UI, verified custom domain binding during deploy | VERIFIED | `targets.ts`, `/api/domains` gate, `DomainManager.tsx`, tests |
| 47 | Deployment integration: checklist → plan gate → health/capacity/size → algorithm; remote VM provisioning; self-hosted push with failover; tunnel/subdomain/custom-domain URL; audit and selection rows | VERIFIED (live E2B/Daytona/Modal/gVisor and self-hosted server agents use fail-closed HTTP contracts; injected transports in tests) | `deploy-runtime.ts`, `orchestrator.ts`, `lib/services/deploy.ts`, tests |
| 48 | Worker jobs: `sandbox-adapter-health`, `server-health-poll`, `tunnel-health-check`, `subdomain-tunnel-sync`, `load-balancer-rebalance` in catalog/scheduler/BullMQ + cron endpoints | VERIFIED | `apps/worker/src/jobs/*`, `apps/worker/src/{env,index}.ts`, `/api/cron/*` routes |
| 49 | Security: six additive permissions, elevated admin + reason on admin actions, break-glass validation for emergency failover/locked subdomain change/token rotation, RLS ENABLE+FORCE on all new tables, cross-tenant isolation, secret redaction | VERIFIED | migrations `4300`–`4305`, guards/routes, tests, static security/RLS gates |
| 50 | Tests, load test and final gates | VERIFIED (see verification evidence) | `docs/verification/phase-43-production-upgrade-evidence.md` |

## 2. Exit criteria

| # | Criterion | State | Evidence |
| --- | --- | --- | --- |
| 1 | Admin panel shows four adapters with env-var and health status | VERIFIED | `/admin/deployment/sandbox-providers` + route test asserts 4 adapters + presence text, no secrets |
| 2 | Admin can enable/disable adapters; disabled excluded from routing | VERIFIED | `mutateSandboxProvider` + `getActiveAdapter` tests |
| 3 | Admin can tick/untick checklist; applies to next deployment | VERIFIED | checklist test + deploy integration selection rows |
| 4 | Free-tier deploy gets `{slug}.abhibhideveloper.tech` via tunnel | VERIFIED with mocked Cloudflare DNS; live Cloudflare BLOCKED_BY_EXTERNAL_DEPENDENCY | free-tier orchestrate test asserts URL, CNAME, route, `status=tunneled`, `sslStatus=active` |
| 5 | Free-tier user cannot change subdomain (403 structured) | VERIFIED | `selfServiceChangeSubdomain` test asserts `FEATURE_RESTRICTED` + upgradePath |
| 6 | Pro-tier deploy provisions remote VM adapter + binds custom domain + SSL active | VERIFIED with injected adapter transport; live provider BLOCKED_BY_EXTERNAL_DEPENDENCY | Pro orchestrate test asserts `remote_vm:e2b`, sandbox calls, custom domain URL, `ssl_status=active` |
| 7 | 5 servers weights 100/50/25/25/10 distribute proportionally over 10 deploys | VERIFIED | weighted service test yields 5/2/1/1/1 across weights |
| 8 | Server A unhealthy → failover to Server B, no lost deployment | VERIFIED | failover integration test asserts success on secondary, `decision_reason=failover`, audit, server marked unhealthy |
| 9 | All four algorithms work | VERIFIED | pure algorithm tests (least_load, least_connections, weighted_round_robin, affinity) |
| 10 | `.env` secrets never returned; presence check only | VERIFIED | env leak assertions in service/route tests and log/response checks |
| 11 | Tunnel route validation (SSRF, external origins) | VERIFIED | origin allowlist, metadata/link-local block, health-check URL validation tests |
| 12 | Cross-tenant isolation for subdomains/routes/decisions | VERIFIED | org subdomain 403, admin hostname conflict, tenant route assertion tests, RLS policies |
| 13 | All existing Phase 1–42 tests pass (no regression) | VERIFIED | full workspace `pnpm test`/lint/typecheck gates recorded in evidence |
| 14 | Ledger shows all features VERIFIED with evidence | VERIFIED | this ledger + evidence note |
| 15 | Load test: 100 concurrent deployments across 5 servers all succeed | VERIFIED (routing/load-balancer contract level) | 100 concurrent `executeWithFailover` test |
| 16 | Phase 33 kill switch works with new adapters/servers | VERIFIED | `project_suspension` global control + deployments flag gate tests |

## 3. Honest external dependency boundaries

No live E2B, Daytona, Modal, gVisor, Cloudflare API, Cloudflare Tunnel daemon (`cloudflared`)
or self-hosted server agent credentials/processes are configured in this workspace. Adapters
and tunnel/DNS managers are implemented against documented HTTP contracts with injected
transports in tests. Any live call fails closed (`PROVIDER_NOT_CONFIGURED` / `SERVICE_UNAVAILABLE`)
and is not claimed as externally verified. The admin/health/provision endpoints require
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH`, tunnel token env vars and
the respective adapter env vars set in `.env` before they can operate live.
