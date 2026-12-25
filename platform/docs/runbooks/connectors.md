# Runbook: connectors, vault and workflows

## Signals
- User cannot connect a provider: `CONNECTOR_NOT_CONFIGURED`,
  `CONNECTOR_AUTH_REQUIRED`, `PROVIDER_ERROR` or `RATE_LIMITED`.
- A connector action or workflow step fails.
- Admin -> Connectors shows unhealthy checks or failed jobs.

## Configuration
- `CONNECTOR_VAULT_KEY` must be a 32-byte base64 key (`CONNECTOR_VAULT_KEY_ID`
  selects the key id). Without it, credential storage/loading fails closed with
  `CONNECTOR_NOT_CONFIGURED`.
- OAuth providers require `CONNECTOR_<PROVIDER>_CLIENT_ID` and
  `CONNECTOR_<PROVIDER>_CLIENT_SECRET` (GitHub, Vercel, Supabase, Cloudflare).
- Webhooks require `GITHUB_WEBHOOK_SECRET` / `STRIPE_WEBHOOK_SECRET` /
  `CONNECTOR_WEBHOOK_SECRET`.

## Diagnosis
1. Admin -> Connectors:
   - Effective status = active only when an adapter exists and is enabled.
     Adapter-less rows are always displayed as coming soon.
   - Connections table (workspace, provider, account, status, last tested).
   - Health checks, recent jobs, and usage events.
2. For a user connection, Dashboard -> Integrations shows the stored (masked)
   metadata and supports Test and Revoke.
3. Check `connector_execution_jobs` and `connector_execution_events` for the
   failing action, status, latency and error metadata.
4. Rate limits are per connection (default 60 requests / 60 s). `429` includes
   retry-after metadata and an event in `connector_rate_limit_events`.

## Actions
- Request provider status changes (active/coming_soon/disabled) in
  Admin -> Connectors with a reason. A provider without a real adapter can never
  be forced active.
- Revoke a connection (elevated + reason) from Admin -> Connectors; users can
  revoke their own from Dashboard -> Integrations. Revocation removes credential
  references and causes dependent workflow steps to fail closed.
- If the vault key is rotated, update `CONNECTOR_VAULT_KEY`/`_KEY_ID` and have
  users reconnect; old ciphertext cannot be decrypted.
- Re-run a workflow from Dashboard -> Integrations. Failed runs stop at the
  first failing step and record the run as failed.

## Verification
- `pnpm --filter @getlayers/connectors test`
- `phase14-24.test.ts` connector tests (no adapter -> coming_soon and rejected;
  rejected credentials store nothing; OAuth start/unconfigured webhook/bad
  signature/revoked connection/missing vault key all fail closed).
