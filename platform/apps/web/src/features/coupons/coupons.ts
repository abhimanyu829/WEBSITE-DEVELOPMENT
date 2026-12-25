import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { grantCredits, reverseLedgerEntry } from "@/features/credits/credits";

export type CouponType = "percentage_discount" | "fixed_amount" | "credits" | "free_trial_days";

interface RpcResult {
  ok?: boolean;
  code?: string;
  idempotent?: boolean;
  redemption_id?: string;
}

export interface CouponRow {
  id: string;
  campaign_id?: string | null;
  code: string;
  type: string;
  value: number;
  max_discount?: number | null;
  currency?: string;
  plan_key?: string | null;
  duration_days?: number | null;
  model_ids?: unknown;
  global_limit?: number | null;
  per_user_limit?: number;
  redeemed_count?: number;
  starts_at?: string | null;
  expires_at?: string | null;
  first_purchase_only?: boolean;
  auto_apply?: boolean;
  status: string;
  metadata?: Record<string, unknown>;
}

export interface CouponEvaluation {
  coupon: CouponRow;
  eligible: boolean;
  discountAmount: number;
  benefit: JsonObject;
  reasonCode: string | null;
  reason: string | null;
}

function nowMs(): number {
  return Date.now();
}

function parseTime(value: unknown): number | null {
  if (!value) return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

export async function listPublicCoupons(): Promise<CouponRow[]> {
  await ensureExtensionSeed();
  const rows = await getStore().list<CouponRow>("coupon_codes", { status: "active" }, { orderBy: "created_at", ascending: false, limit: 100 });
  const now = nowMs();
  return rows.filter((coupon) => {
    const starts = parseTime(coupon.starts_at);
    const expires = parseTime(coupon.expires_at);
    return (starts === null || starts <= now) && (expires === null || expires > now);
  });
}

export async function getCouponByCode(code: string): Promise<CouponRow | null> {
  await ensureExtensionSeed();
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  const store = getStore();
  const all = await store.list<CouponRow>("coupon_codes", {}, { limit: 500 });
  return all.find((row) => String(row.code).trim().toUpperCase() === normalized) ?? null;
}

async function countCompletedPurchases(orgId: string): Promise<number> {
  const store = getStore();
  const subs = await store.list<Record<string, unknown>>("subscriptions", { org_id: orgId, status: "active" });
  return subs.filter((row) => Number(row.amount_inr ?? row.amount ?? 0) > 0 || row.razorpay_payment_id).length;
}

async function countUserRedemptions(orgId: string, couponId: string, userId: string | null): Promise<number> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("coupon_redemptions", { org_id: orgId, coupon_id: couponId, status: "redeemed" }, { limit: 1000 });
  return rows.filter((row) => !userId || !row.user_id || row.user_id === userId).length;
}

async function checkEligibilityRules(orgId: string, coupon: CouponRow, input: { planId?: string | null; amountInr?: number; firstPurchase?: boolean; userId?: string | null }): Promise<{ ok: boolean; reason: string | null }> {
  const store = getStore();
  if (coupon.plan_key && input.planId && coupon.plan_key !== input.planId) {
    return { ok: false, reason: `This coupon is only valid for the ${coupon.plan_key} plan.` };
  }
  if (coupon.first_purchase_only) {
    const purchases = await countCompletedPurchases(orgId);
    if (purchases > 0) return { ok: false, reason: "This coupon is only valid for a first purchase." };
  }
  const rules = await store.list<Record<string, unknown>>("coupon_eligibility_rules", { coupon_id: coupon.id });
  const activePlan = input.planId ?? String((await store.requireOrg(orgId)).plan);
  for (const rule of rules) {
    const ruleType = String(rule.rule_type);
    const config = (rule.config ?? {}) as Record<string, unknown>;
    if (ruleType === "plan") {
      const plans = Array.isArray(config.plans) ? config.plans.map(String) : typeof config.plan_key === "string" ? [config.plan_key] : [];
      if (plans.length > 0 && !plans.includes(activePlan)) return { ok: false, reason: `This coupon is not valid on the ${activePlan} plan.` };
    }
    if (ruleType === "min_amount") {
      const min = Number(config.amount_inr ?? config.min_amount ?? 0);
      if (Number.isFinite(min) && min > 0 && Number(input.amountInr ?? 0) < min) {
        return { ok: false, reason: `This coupon requires a minimum order of INR ${min}.` };
      }
    }
    if (ruleType === "first_purchase") {
      const purchases = await countCompletedPurchases(orgId);
      if (purchases > 0) return { ok: false, reason: "This coupon is only valid for a first purchase." };
    }
    if (ruleType === "allowed_users") {
      const userIds = Array.isArray(config.user_ids) ? config.user_ids.map(String) : [];
      if (userIds.length > 0 && !userIds.includes(String(input.userId ?? ""))) {
        return { ok: false, reason: "This coupon is not available for your account." };
      }
    }
  }
  return { ok: true, reason: null };
}

export async function evaluateCoupon(input: {
  orgId: string;
  userId: string | null;
  code: string;
  planId?: string | null;
  amountInr?: number;
  firstPurchase?: boolean;
}): Promise<CouponEvaluation> {
  await ensureExtensionSeed();
  const coupon = await getCouponByCode(input.code);
  const fail = (reasonCode: string, reason: string): CouponEvaluation => ({
    coupon: coupon ?? ({ id: "", code: input.code, type: "", value: 0, status: "unknown" } as CouponRow),
    eligible: false,
    discountAmount: 0,
    benefit: {},
    reasonCode,
    reason,
  });
  if (!coupon) return fail("COUPON_INVALID", "Coupon code is not valid.");
  if (coupon.status !== "active") return fail("COUPON_INVALID", "This coupon is no longer active.");
  const now = nowMs();
  const starts = parseTime(coupon.starts_at);
  const expires = parseTime(coupon.expires_at);
  if (starts !== null && starts > now) return fail("COUPON_INVALID", "This coupon is not active yet.");
  if (expires !== null && expires <= now) return fail("COUPON_EXPIRED", "This coupon has expired.");
  if (coupon.global_limit !== null && coupon.global_limit !== undefined && Number(coupon.redeemed_count ?? 0) >= Number(coupon.global_limit)) {
    return fail("COUPON_EXHAUSTED", "This coupon has reached its redemption limit.");
  }
  const perUser = Number(coupon.per_user_limit ?? 1);
  const used = await countUserRedemptions(input.orgId, coupon.id, input.userId);
  if (used >= perUser) return fail("COUPON_ALREADY_REDEEMED", "You have already redeemed this coupon.");
  const eligibility = await checkEligibilityRules(input.orgId, coupon, { planId: input.planId ?? null, amountInr: input.amountInr ?? 0, ...(input.firstPurchase !== undefined ? { firstPurchase: input.firstPurchase } : {}), userId: input.userId });
  if (!eligibility.ok) return fail("COUPON_INELIGIBLE", eligibility.reason ?? "You are not eligible for this coupon.");

  const amount = Math.max(Number(input.amountInr ?? 0), 0);
  let discountAmount = 0;
  const benefit: JsonObject = {};
  if (coupon.type === "percentage_discount") {
    const raw = (amount * Number(coupon.value)) / 100;
    const capped = coupon.max_discount !== null && coupon.max_discount !== undefined ? Math.min(raw, Number(coupon.max_discount)) : raw;
    discountAmount = Math.round(Math.max(capped, 0) * 100) / 100;
    benefit.discount_type = "percentage";
    benefit.percentage = Number(coupon.value);
  } else if (coupon.type === "fixed_amount") {
    discountAmount = Math.round(Math.min(Math.max(Number(coupon.value), 0), amount || Number(coupon.value)) * 100) / 100;
    benefit.discount_type = "fixed";
  } else if (coupon.type === "credits") {
    benefit.credits = Math.max(Math.trunc(Number(coupon.value)), 0);
    benefit.wallet_type = "promotional_credits";
  } else if (coupon.type === "free_trial_days") {
    benefit.trial_days = Math.max(Math.trunc(Number(coupon.value) || Number(coupon.duration_days) || 0), 0);
  } else {
    return fail("COUPON_INVALID", "This coupon type is not supported.");
  }
  if (coupon.plan_key) benefit.plan_key = coupon.plan_key;
  if (coupon.duration_days) benefit.duration_days = Number(coupon.duration_days);
  return { coupon, eligible: true, discountAmount, benefit, reasonCode: null, reason: null };
}

export function assertCouponEligible(evaluation: CouponEvaluation): void {
  if (evaluation.eligible) return;
  const code = (evaluation.reasonCode ?? "COUPON_INVALID") as "COUPON_INVALID" | "COUPON_EXPIRED" | "COUPON_EXHAUSTED" | "COUPON_INELIGIBLE" | "COUPON_ALREADY_REDEEMED";
  const status = code === "COUPON_ALREADY_REDEEMED" ? 409 : code === "COUPON_EXHAUSTED" ? 409 : 400;
  throw new AppError(code, evaluation.reason ?? "Coupon cannot be applied.", status, { couponCode: evaluation.coupon.code });
}

/**
 * Redeems a coupon through the atomic RPC (row lock on coupon_codes in
 * Postgres, in-process lock locally), then attaches the computed benefit and
 * discount to the redemption. Concurrent requests for the final slot cannot
 * both succeed.
 */
export async function redeemCoupon(input: {
  orgId: string;
  userId: string | null;
  code: string;
  orderId?: string | null;
  planId?: string | null;
  amountInr?: number;
  firstPurchase?: boolean;
}): Promise<{ redemptionId: string; discountAmount: number; benefit: JsonObject; coupon: CouponRow; idempotent: boolean }> {
  const evaluation = await evaluateCoupon(input);
  assertCouponEligible(evaluation);
  const coupon = evaluation.coupon;
  const store = getStore();
  const result = await store.rpc<RpcResult>("redeem_coupon_atomic", {
    p_org_id: input.orgId,
    p_coupon_id: coupon.id,
    p_user_id: input.userId,
    p_order_id: input.orderId ?? null,
  });
  if (!result?.ok) {
    const code = (result?.code ?? "COUPON_INVALID") as "COUPON_INVALID" | "COUPON_EXPIRED" | "COUPON_EXHAUSTED" | "COUPON_ALREADY_REDEEMED";
    throw new AppError(code, code === "COUPON_EXHAUSTED" ? "This coupon has reached its redemption limit." : code === "COUPON_ALREADY_REDEEMED" ? "You have already redeemed this coupon." : "Coupon code is not valid.", 400);
  }
  if (result.idempotent) {
    const existing = await store.getOne<Record<string, unknown>>("coupon_redemptions", { order_id: input.orderId ?? "", coupon_id: coupon.id });
    return {
      redemptionId: String(existing?.id ?? ""),
      discountAmount: Number(existing?.discount_amount ?? evaluation.discountAmount),
      benefit: (existing?.benefit ?? evaluation.benefit) as JsonObject,
      coupon,
      idempotent: true,
    };
  }
  const redemptionId = String(result.redemption_id);
  const benefit: JsonObject = { ...evaluation.benefit };
  let ledgerId: string | null = null;
  if (coupon.type === "credits" && Number(benefit.credits ?? 0) > 0) {
    const granted = await grantCredits({
      orgId: input.orgId,
      userId: input.userId,
      amount: Number(benefit.credits),
      source: "coupon",
      walletType: "promotional_credits",
      operationType: "coupon",
      operationId: `coupon:${redemptionId}`,
      metadata: { couponId: coupon.id, code: coupon.code },
      createdBy: input.userId,
    });
    ledgerId = granted.ledgerId;
    benefit.ledger_id = ledgerId;
  }
  await store.updateRows("coupon_redemptions", { id: redemptionId }, {
    discount_amount: evaluation.discountAmount,
    benefit,
    currency: coupon.currency ?? "INR",
  });
  const limitRow = await store.getOne<Record<string, unknown>>("coupon_user_limits", { org_id: input.orgId, coupon_id: coupon.id, user_id: input.userId ?? "" });
  if (limitRow) {
    await store.updateRows("coupon_user_limits", { id: limitRow.id }, { redeemed_count: Number(limitRow.redeemed_count ?? 0) + 1, updated_at: new Date().toISOString() });
  } else {
    await store.insertRow("coupon_user_limits", { org_id: input.orgId, coupon_id: coupon.id, user_id: input.userId, redeemed_count: 1 });
  }
  await store.insertRow("coupon_redemption_events", {
    org_id: input.orgId,
    redemption_id: redemptionId,
    event_type: "redeemed",
    metadata: { code: coupon.code, discountAmount: evaluation.discountAmount, orderId: input.orderId ?? null },
  });
  return { redemptionId, discountAmount: evaluation.discountAmount, benefit, coupon, idempotent: false };
}

/** Compensates a redemption: restores coupon counters, records a reversal and reverses any granted credits. */
export async function reverseCouponRedemption(input: { orgId: string; redemptionId: string; reason: string; actorUserId: string | null }): Promise<{ reversalId: string; ledgerId: string | null }> {
  await ensureExtensionSeed();
  if (!input.reason.trim()) throw new AppError("VALIDATION_ERROR", "A reason is required to reverse a coupon redemption.", 400);
  const store = getStore();
  const redemption = await store.getOne<Record<string, unknown>>("coupon_redemptions", { id: input.redemptionId, org_id: input.orgId });
  if (!redemption) throw new AppError("NOT_FOUND", "Coupon redemption not found.", 404);
  if (redemption.status === "reversed") throw new AppError("CONFLICT", "Coupon redemption is already reversed.", 409);
  const coupon = await store.getOne<Record<string, unknown>>("coupon_codes", { id: redemption.coupon_id });
  const benefit = (redemption.benefit ?? {}) as Record<string, unknown>;
  let ledgerId: string | null = null;
  if (typeof benefit.ledger_id === "string") {
    const reversed = await reverseLedgerEntry({ orgId: input.orgId, ledgerId: benefit.ledger_id, reason: input.reason.trim(), createdBy: input.actorUserId });
    ledgerId = reversed.reversalLedgerId;
  }
  await store.updateRows("coupon_redemptions", { id: input.redemptionId }, { status: "reversed", reversed_at: new Date().toISOString() });
  if (coupon) {
    await store.updateRows("coupon_codes", { id: coupon.id }, { redeemed_count: Math.max(Number(coupon.redeemed_count ?? 0) - 1, 0) });
  }
  const userLimit = await store.getOne<Record<string, unknown>>("coupon_user_limits", { org_id: input.orgId, coupon_id: redemption.coupon_id, user_id: redemption.user_id ?? "" });
  if (userLimit) {
    await store.updateRows("coupon_user_limits", { id: userLimit.id }, { redeemed_count: Math.max(Number(userLimit.redeemed_count ?? 0) - 1, 0), updated_at: new Date().toISOString() });
  }
  const reversal = await store.insertRow("coupon_reversals", {
    org_id: input.orgId,
    redemption_id: input.redemptionId,
    reason: input.reason.trim(),
    ledger_id: ledgerId,
    amount: Math.trunc(Number(redemption.discount_amount ?? 0)),
    created_by: input.actorUserId,
  });
  await store.insertRow("coupon_redemption_events", {
    org_id: input.orgId,
    redemption_id: input.redemptionId,
    event_type: "reversed",
    metadata: { reason: input.reason.trim(), ledgerId },
  });
  return { reversalId: String(reversal.id), ledgerId };
}

export async function listCampaigns(orgId?: string | null): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  void orgId;
  return getStore().list<Record<string, unknown>>("coupon_campaigns", {}, { orderBy: "created_at", ascending: false, limit: 100 });
}

export async function listCouponCodes(): Promise<CouponRow[]> {
  await ensureExtensionSeed();
  return getStore().list<CouponRow>("coupon_codes", {}, { orderBy: "created_at", ascending: false, limit: 200 });
}

export async function listOrgRedemptions(orgId: string, limit = 100): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  return getStore().list<Record<string, unknown>>("coupon_redemptions", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit });
}
