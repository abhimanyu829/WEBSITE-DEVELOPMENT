# Runbook: credits, coupons and campaigns

## Signals
- Users report missing credits or failed AI edits (`CREDITS_INSUFFICIENT`).
- Coupon returns `COUPON_EXHAUSTED`, `COUPON_ALREADY_REDEEMED` or `COUPON_INELIGIBLE`.
- Finance reconciliation reports `credit_ledger_allocations` or `coupon_counters` discrepancies.

## Diagnosis
1. Inspect the workspace ledger and allocations:
   - Admin -> Users & credits -> select workspace (calls `GET /api/admin/credits?orgId=`).
   - The balance summary sums unexpired `credit_wallet_allocations`, showing
     balance, reserved and available per wallet (`plan_credits`,
     `purchased_credits`, `promotional_credits`).
2. Verify ledger integrity: the sum of `credit_ledger.amount` for the org and
   wallet must equal the allocation balance. Ledger rows are append-only.
3. Check reservations in `credit_reservations` for stale `reserved` holds.
   Releasing a reservation restores availability without touching the ledger.
4. For coupon issues, inspect `coupon_codes` (status, limits, expiry),
   `coupon_redemptions`, `coupon_user_limits` and `coupon_reversals`.

## Actions
- Grant promotional credits: Admin -> Users & credits -> grant form. Requires
  elevated admin and a reason; writes `source=admin_grant` ledger row in
  `promotional_credits`, audited.
- Reverse an entry: select the ledger row and submit a reason. A compensating
  row (`operation_type=reversal`, `reverses_ledger_id`) is appended and an
  intervention is recorded. Repeat requests are idempotent.
- Disable a live coupon: Admin -> Coupons -> Disable (elevated + reason).
- Reverse a redemption: Admin -> Coupons -> Reverse a redemption (elevated +
  reason). Restores coupon and per-user counters and reverses credits if the
  coupon granted credits.
- Never edit or delete ledger rows directly, including in SQL.

## Verification
- `pnpm --filter @getlayers/web test` includes the credits and coupon suites in
  `src/features/__tests__/phase14-24.test.ts`.
- After manual repair, run Admin -> Finance -> Run check; discrepancies should
  be empty for the affected org.

## Escalation
If ledger and allocation sums diverge and the cause is unknown, do not adjust
balances directly. Capture the org id, wallet and ledger window, then open an
incident using `docs/runbooks/incident-response.md`.
