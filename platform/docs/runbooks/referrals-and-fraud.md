# Runbook: referrals, fraud review and disputes

## Signals
- A conversion appears with status `held`.
- A user opens a dispute from Dashboard -> Referrals.
- Cash reward needs manual payout marking.

## Diagnosis
1. Admin -> Referrals shows the program configuration, rules, fraud queue,
   disputes and rewards.
2. `referral_risk_assessments` stores the score and reasons for each conversion
   (`self_referral_same_user`, `same_workspace`, `no_attribution_record`,
   `no_click_evidence`, `multiple_referrals_24h`, high velocity, disposable
   email/domain checks).
3. Attribution follows the program policy (`first_touch` or `last_touch`) within
   `attribution_window_days`; a workspace can only be attributed once per active
   window. Self-referral (same workspace or same user) is blocked/held.

## Actions
- Approve or reject a held conversion: Admin -> Referrals -> fraud queue.
  Requires elevated admin and a reason. Approving pays rule-based rewards
  through the credit ledger; rejecting pays nothing.
- Resolve a dispute: choose `resolved` or `rejected` and write a resolution
  (min 4 chars). Audited.
- Mark a cash reward paid: select a pending/approved cash reward, enter the
  payout provider reference (UTR/payout id) and a reason. Requires elevated
  admin.
- Reverse a reward: elevated + reason. Credit rewards append a compensating
  ledger reversal; cash rewards are marked reversed. Audited.
- Program changes (status, attribution policy/window, risk threshold) are made
  in the program form with a reason and audited.

## Verification
- Automated coverage: `phase14-24.test.ts` referral tests (self-referral
  rejection, first-touch idempotency, approved reward payment, risky conversion
  held without rewards, conversion without attribution fails closed).

## Notes
- Never create referral rewards by direct DB insert; paid credit rewards must
  have a backing ledger entry or finance reconciliation will flag them.
