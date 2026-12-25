# Runbook: finance reports and reconciliation

## Signals
- Admin -> Finance reconciliation shows discrepancies or `ok: false`.
- Monthly close/export requested.
- A paid payment is missing an invoice.

## Report
Admin -> Finance (default last 30 days; apply a date range to change):
- Payments: count, gross INR, invoiced INR, revenue by plan, payment rows
  (subscription id, workspace, plan, status, payment id, order id, amount).
- Credit purchases: count, credits granted, reversals.
- Coupons: redeemed, reversed, net discount INR.
- Referral rewards: credits issued, cash pending/paid/reversed.
- Subscriptions by status.
- Export payments CSV (client-side from the rendered report rows).

All figures are summed from persisted rows (`subscriptions`, `billing_invoices`,
`credit_ledger`, `coupon_redemptions`, `referral_rewards`, `plan_versions`).
Nothing is estimated.

## Reconciliation
1. Enter a reason (min 4 chars, audited).
2. "Run check" calls `reconcileFinance({ repair: false })` (platform admin).
3. "Check & repair" calls `reconcileFinance({ repair: true })` (elevated admin)
   and records an `admin_interventions` entry `finance_repaired`.

Checks performed:
- Every subscription row with `razorpay_payment_id` has a matching paid
  `billing_invoices` row (`provider_payment_id`). Repair generates missing
  paid invoices at the latest plan price and increments `repaired`.
- Every paid invoice references an existing subscription payment row.
- Per workspace + wallet: sum of `credit_ledger.amount` equals sum of
  `credit_wallet_allocations.balance`.
- Each coupon's `redeemed_count` equals non-reversed redemption rows.
- Paid credit referral rewards have a backing ledger row; reversed credit
  rewards have a compensating reversal row.

The latest result is stored in `system_settings` key
`finance_reconciliation_latest` and every run is audited as
`admin.finance.reconciled`.

## If discrepancies remain
- `credit_ledger_allocations`: never edit the ledger. Investigate the specific
  org/wallet, capture ledger rows and allocations, and follow
  `docs/runbooks/incident-response.md`.
- `coupon_counters`: inspect redemptions vs reversals; use coupon redemption
  reversal flow rather than editing counters directly.
- `payments_invoices`: verify the Razorpay payment id in the dashboard; repair
  only after confirming the payment is genuinely captured.

## Verification
- `phase14-24.test.ts` finance test: missing invoice detected -> repair creates
  paid invoice (2499 INR) -> discrepancy cleared and report sums match.
