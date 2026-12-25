# Runbook: managed domains, SSL and Cloudflare security

## Signals
- A domain is stuck in `pending_verification`, `dns_propagated` (waiting for DNS
  check), `dns_incorrect`, `certificate_pending` or `failed`.
- Registrar availability/registration returns `PROVIDER_NOT_CONFIGURED`.
- Cloudflare actions return `CONNECTOR_NOT_CONFIGURED` (token missing).

## Status model
Status is computed from real state only (never manually asserted):
1. Suspended/removed assignment -> `suspended` / `removed`.
2. Verification failed -> `failed`; not verified -> `pending_verification`.
3. DNS incorrect -> `dns_incorrect`; not propagated -> `dns_propagated`
   (message "Waiting for DNS propagation check").
4. Certificate failed/expired or expiry passed -> `failed`; not active ->
   `certificate_pending`.
5. Assignment not active -> `certificate_pending`.
6. Verified + propagated + active unexpired certificate + active assignment ->
   `active` (`productionReady: true`; `expiring` within 30 days but still
   production ready).

## Diagnosis
1. Dashboard -> Domains -> Managed domains shows per-domain ownership
   verification, DNS status, certificate status/expiry, assignment status and
   the required TXT/CNAME values.
2. Re-run "Verify ownership" (DNS TXT check) and "Check DNS" (CNAME check over
   DNS-over-HTTPS). Fix the records at the DNS provider first.
3. Certificate: "Create certificate" creates an ACME order and shows the DNS-01
   TXT challenge; publish it, then "Complete certificate". Requires
   `ACME_DIRECTORY_URL` and `ACME_CONTACT_EMAIL`.
4. Cloudflare: Dashboard -> Domains -> Cloudflare security. If not configured,
   add `CLOUDFLARE_API_TOKEN` (and optionally `CLOUDFLARE_ACCOUNT_ID`). Connect a
   zone by managed domain, zone id or zone name; apply a profile
   (basic-website / security-focused / api / ecommerce as seeded) or sync real
   analytics and events.

## Actions
- Remove a managed domain from a project (Dashboard action or
  `DELETE /api/domains/managed/:id`). This does not delete upstream DNS or certs.
- Registrars: Admin -> Domains -> set registrar status active/disabled
  (elevated + reason). Disabled or unconfigured registrars fail availability and
  registration closed.
- Cloudflare zone settings are applied through the Cloudflare API; every action
  is audited as a security event.

## Verification
- `pnpm --filter @getlayers/domains test` and `pnpm --filter @getlayers/cloudflare test`
- `phase14-24.test.ts` domain tests (never active without all real checks;
  expired cert -> failed; availability fails closed without credentials).
