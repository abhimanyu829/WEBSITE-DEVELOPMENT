# Architecture

## Phases 25-35 AI development runtime extension (additive)
- **New packages**: `@getlayers/agent-runtime` (26-step orchestrator, task
  classifier/approval levels, context resolver, output sanitizer, model gateway
  routing + privacy), `@getlayers/context-security` (instruction hierarchy,
  secret redaction, sensitive file exclusion, tool intent, exfiltration and
  source-disclosure detection), `@getlayers/skills` (manifest integrity),
  `@getlayers/agent-terminal` (structured requests, command policy, egress,
  broker, redaction), `@getlayers/tool-gateway` (unified MCP/connector/skill
  gateway), `@getlayers/preview-stream` (opaque preview sessions/tickets),
  `@getlayers/threat-detection` (risk scoring, response rules, incident
  transitions), `@getlayers/emergency-control` (distributed kill switch).
- **Control-plane boundaries**: the planner only proposes structured tool calls.
  File changes are brokered by the Source Access Broker into staged changesets,
  validated (14 steps), and only committed after approval level policy (Level 1
  visual, 2 normal, 3 explicit user approval, 4 platform admin). Generated code
  is never executed in the control plane; builds/validation use Phase 7
  sandboxes, terminal uses an external isolated runner with structured
  executable+args only, and previews deliver an opaque remote-browser stream, not
  app HTML. Every external leg fails closed when unconfigured.
- **Security operations**: security events are scored and mapped to response
  rules (auto-containment only for critical high-confidence events); incidents
  create red alerts in a durable outbox with dedupe/retry/ack and no secrets or
  source. Emergency actions propagate revocation per subsystem with verification
  and escalation; suspension/quarantine are reversible and preserve data.
- **Data**: 17 additive migrations `2500`-`3400` plus seeds; all new tables have
  RLS ENABLED + FORCED. See `docs/phases-25-35-delivery.md`.

## Planes
- **Control plane**: Next.js web/BFF, admin panel, Clerk auth, Supabase Postgres (RLS enabled + forced), Razorpay billing, model gateway, MCP gateway, audit.
- **Data plane**: sandbox runtime (local static verifier, remote E2B/Daytona-compatible service, or Kubernetes + gVisor adapter), immutable deployment snapshots, CSP-sandboxed hosting.
- The control plane never executes AI-generated code. Generated scripts run in opaque-origin iframes with `connect-src 'none'`.

## Monorepo
`apps/web` (Next.js 16), `apps/mcp` (Streamable HTTP MCP), `apps/worker` (BullMQ + health). Packages: `shared`, `config`, `observability`, `db`, `ai`, `sandbox`, `deploy`, `ui`. See `README.md`.

## Trust boundaries
- Clerk Organizations are the only tenant boundary. Server code derives `orgId` from the authenticated session, never from request input.
- Supabase RLS helpers read Clerk JWT v1 (`org_id`, `org_role`) or v2 (`o.id`, `o.rol`) claims; every tenant table has RLS ENABLED and FORCED.
- Storage keys follow `orgs/{org_id}/...`; signed URLs are minted with the user-scoped (RLS-bound) client only.
- Razorpay and Clerk webhooks verify raw-body signatures before JSON parsing and are idempotent by event id with DLQ + reconciliation.
- MCP accepts workspace API keys or Clerk OAuth JWTs with audience + organization validation. Every call is entitlement-gated, rate-limited and audited.

## Data flow: AI edit
Chat prompt → auth/entitlement/model checks → token budget + compaction → prompt guard → provider adapter → Zod-validated JSON file operations → path policy + version snapshots → sandbox verification → bounded repair retries (max 2) → preview refresh → usage/cost/audit records. Publish snapshots immutable files, verifies, deploys, and keeps rollback history.
