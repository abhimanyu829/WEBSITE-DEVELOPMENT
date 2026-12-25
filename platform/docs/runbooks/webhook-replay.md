# Runbook: webhook replay

## Razorpay
1. Check **Admin → Billing** webhook events and DLQ (`/admin/billing/dlq`).
2. Signature failures: confirm `RAZORPAY_WEBHOOK_SECRET` matches dashboard; raw body must be used unmodified.
3. Click **Replay** on the DLQ entry or call `POST /api/admin/dlq/:id/replay`. Entitlement changes are idempotent by `event_id` and `recordSubscription`.
4. If events were lost entirely, run **Run reconciliation** or `POST /api/cron/reconcile` with `CRON_SECRET`; drift repairs from Razorpay state.
5. Verify org plan/entitlements and `audit_logs` (`billing.activated`).

## Clerk
1. Check DLQ entries with `provider = clerk` and `/api/cron/retry-webhooks`.
2. Trigger identity reconciliation: `POST /api/cron/reconcile-identity`; it pulls users, organizations and memberships from Clerk and repairs missing mirror rows.
3. Confirm `audit_logs` contains `identity.reconciled` and the affected membership/org.
