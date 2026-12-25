# Runbook: provider outage (AI / hosting / billing / Supabase)

## AI model provider outage
- Studio returns `PROVIDER_ERROR`; no silent fallback. Admin may disable the failing model (fail explicit) and enable another configured provider; built-in Studio Local Engine remains available.
- Check provider status page; consider raising `max_tokens_per_run` only after recovery.

## Razorpay outage
- Checkout creation fails closed (`PAYMENT_ERROR`); existing entitlements remain at last known good state. Webhook delivery resumes automatically; run reconciliation after recovery.

## Supabase / database outage
- `/health/ready` returns 503; deployments should fail readiness and stop.
- Do not switch to a different org's data; restore via Supabase PITR if data corruption (see backup drill).

## Hosting provider (Vercel/local)
- If Vercel fails, choose `provider: "local"` per deployment (CSP-sandboxed GetLayers Hosting) or roll back to previous ready deployment.
- Vercel outage does not affect control plane.
