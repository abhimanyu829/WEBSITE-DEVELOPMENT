# Launch checklist

## Security
- [ ] Production Supabase migration `0001` + `0002` applied; `check-rls` gate green (33 tables ENABLE + FORCE).
- [ ] pgTAP RLS suite (`packages/db/rls-tests`) green against staging/production-like database (`supabase test db`).
- [ ] Clerk production keys, JWT template claims (`org_id`/`o.id`), webhook signing secret configured; nine event types tested.
- [ ] Razorpay live keys, webhook URL `/api/billing/razorpay/webhook`, webhook secret, plan ids configured; test payment + replay.
- [ ] `ALLOW_DEMO_MODE=false`; all secrets in host env/secret manager; Gitleaks + audit green.
- [ ] Penetration test / security checklist signed off.

## Reliability
- [ ] `/health/ready` passes on staging and production; alerts tested.
- [ ] Worker running with Redis (reconcile-billing, reconcile-identity, retry-dlq-webhooks, sandbox-orphan-cleanup).
- [ ] Backup restore drill successful; Supabase PITR enabled; RTO 2h / RPO 15m documented.
- [ ] Load test baseline recorded (see `.github/workflows/load-test.yml`).
- [ ] Sentry DSNs configured for web/mcp/worker; test error appears with no PII.

## Operations
- [ ] On-call rotation and incident channel active.
- [ ] Status page `/status` checked and component statuses initialized.
- [ ] Support inbox/tickets monitored.
- [ ] Runbooks reviewed and exercised in staging.
- [ ] Rollback procedure tested (Vercel previous deployment + MCP previous image).
