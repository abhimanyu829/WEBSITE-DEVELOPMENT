# Runbook: incident response

1. **Declare**: open incident channel, assign Incident Commander and Scribe. Severity: SEV1 (all workspaces down / data risk), SEV2 (major feature broken), SEV3 (single workspace / degraded).
2. **Triage**: check `/health/ready`, status page components, Sentry, `x-request-id` logs, provider status pages (Clerk, Supabase, Razorpay, model providers, sandbox, hosting).
3. **Mitigate**: use feature flags (`maintenance_mode`, `deployments`, `mcp`, `premium_models`) or provider switch; rollback web via Vercel previous deployment, MCP via previous image; never run destructive SQL without expand/contract plan.
4. **Communicate**: update `/status` and support tickets every 15–30 minutes for SEV1/2.
5. **Resolve**: confirm health, error rate and key workflows (fork → edit → publish → MCP) before closing.
6. **Review**: blameless postmortem within 48h with timeline, impact, root cause and owned action items.

## Phases 25-35 AI runtime security incidents
For AI development runtime incidents, use `/admin/security` and follow `docs/runbooks/ai-runtime-security.md`: terminate/force-logout/isolate from Live sessions (per-subsystem confirmation, 5s SLA), disable global controls if systemic, verify revocation propagation and termination verification, review the red alert outbox (no secrets/source in alerts), and preserve data when suspending accounts or quarantining workspaces.
