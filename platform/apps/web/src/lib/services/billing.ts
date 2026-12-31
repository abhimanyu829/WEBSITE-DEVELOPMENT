import { createHmac, timingSafeEqual } from "node:crypto";
import { getStore, nowIso, publicTemplate } from "@getlayers/db";
import {
  AppError,
  getPlan,
  PLAN_CATALOG,
  shortId,
  type AuthContext,
  type OrganizationRow,
  type PlanId,
  type SubscriptionRow,
} from "@getlayers/shared";
import { env } from "@/lib/env";
import { evaluateCoupon, redeemCoupon } from "@/features/coupons/coupons";
import { convertReferral } from "@/features/referrals/referrals";
import { fulfilCreditPackagePurchase, getCreditPackage } from "@/features/credits/credits";
import { requireBillingProfileForPayment } from "@/features/billing/gate";
import { handlePaymentSuccessInvoice } from "@/features/billing/invoices";
import { emitEmailEvent } from "@getlayers/email-core";
import { getDefaultPlanOptionAmount, getLivePlan, type ManagedBillingOption, type ManagedPlanDefinition } from "@/features/plans/catalog";

async function emitBillingEmail(eventKey: string, orgId: string, variables: Record<string, unknown>, idempotencyKey: string, userId?: string | null): Promise<void> {
  try {
    await emitEmailEvent(eventKey, {
      orgId,
      ...(userId ? { userId } : {}),
      variables: { ...variables, orgId, ...(userId ? { userId } : {}) },
      idempotencyKey,
    });
  } catch {
    // Email orchestration is durable in the outbox and must never fail payment processing.
  }
}

type BillingOptionId = "monthly" | "yearly" | "lifetime";

export function razorpayConfigured(): boolean {
  const keyId = env.razorpayKeyId;
  const keySecret = env.razorpayKeySecret;
  return Boolean(keyId && keySecret && !keyId.includes("your_") && !keySecret.includes("your_"));
}

async function razorpayClient(): Promise<any> {
  const keyId = env.razorpayKeyId;
  const keySecret = env.razorpayKeySecret;
  if (!razorpayConfigured() || !keyId || !keySecret) throw new AppError("PAYMENT_ERROR", "Razorpay is not configured on this server.", 503);
  const mod: any = await import("razorpay");
  const Razorpay = mod.default ?? mod;
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function addPeriod(date: Date, option: BillingOptionId): string | null {
  if (option === "lifetime") return null;
  const next = new Date(date.getTime());
  if (option === "monthly") next.setUTCMonth(next.getUTCMonth() + 1);
  if (option === "yearly") next.setUTCFullYear(next.getUTCFullYear() + 1);
  return next.toISOString();
}

function optionFor(plan: PlanId, billingOption: BillingOptionId) {
  const definition = getPlan(plan);
  const option = definition.billingOptions.find((o) => o.id === billingOption);
  if (!option) throw new AppError("VALIDATION_ERROR", `${definition.name} does not support the ${billingOption} billing option.`, 400);
  return option;
}

async function liveOptionFor(plan: PlanId, billingOption: BillingOptionId): Promise<{ definition: ManagedPlanDefinition; option: ManagedBillingOption }> {
  const definition = await getLivePlan(plan);
  const option = definition.billingOptions.find((o) => o.id === billingOption);
  if (!option) throw new AppError("VALIDATION_ERROR", `${definition.name} does not support the ${billingOption} billing option.`, 400);
  return { definition, option };
}

function subscriptionPlanId(plan: PlanId, billingOption: BillingOptionId, option?: ManagedBillingOption): string | null {
  if (option?.razorpayPlanId) return option.razorpayPlanId;
  if (plan !== "pro") return null;
  if (option) {
    const defaultAmount = getDefaultPlanOptionAmount(plan, billingOption);
    if (defaultAmount !== null && option.amountInr !== defaultAmount) {
      return null;
    }
  }
  if (billingOption === "monthly") return env.razorpayPlanProMonthly ?? null;
  if (billingOption === "yearly") return env.razorpayPlanProYearly ?? null;
  return null;
}

export type CheckoutSession =
  | { mode: "demo"; plan: PlanId; billingOption: BillingOptionId; amountInr: number; message: string }
  | {
      mode: "razorpay";
      keyId: string;
      kind: "subscription" | "order";
      id: string;
      plan: PlanId;
      billingOption: BillingOptionId;
      amountInr: number;
      currency: "INR";
      name: string;
      description: string;
      prefill: { name: string; email: string };
      notes: Record<string, string>;
      couponCode?: string;
      discountInr?: number;
      payableInr?: number;
    };

export async function createCheckoutSession(input: { auth: AuthContext; plan: "pro" | "enterprise"; billingOption: BillingOptionId; couponCode?: string | undefined }): Promise<CheckoutSession> {
  const { auth } = input;
  // Secure Billing Profile Gate: no order/subscription intent is ever created
  // until the workspace billing profile is complete and its email is verified.
  await requireBillingProfileForPayment({
    orgId: auth.orgId,
    userId: auth.userId,
    entryPoint: "plan_checkout",
    metadata: { plan: input.plan, billingOption: input.billingOption },
  });
  const { definition: livePlan, option } = await liveOptionFor(input.plan, input.billingOption);
  const org = await getStore().requireOrg(auth.orgId);
  if (org.plan === input.plan && org.plan_status === "active" && input.plan !== "pro") {
    throw new AppError("CONFLICT", `This workspace already has lifetime ${livePlan.name} access.`, 409);
  }

  const planId = option.interval === "one_time" ? null : subscriptionPlanId(input.plan, input.billingOption, option);
  let discountInr = 0;
  let couponType: string | null = null;
  let couponCode: string | null = null;
  if (input.couponCode) {
    const evaluation = await evaluateCoupon({
      orgId: auth.orgId,
      userId: auth.userId,
      code: input.couponCode,
      planId: input.plan,
      amountInr: option.amountInr,
    });
    if (!evaluation.eligible) {
      const code = (evaluation.reasonCode ?? "COUPON_INVALID") as "COUPON_INVALID" | "COUPON_EXPIRED" | "COUPON_EXHAUSTED" | "COUPON_INELIGIBLE" | "COUPON_ALREADY_REDEEMED";
      throw new AppError(code, evaluation.reason ?? "Coupon cannot be applied.", code === "COUPON_INELIGIBLE" || code === "COUPON_INVALID" ? 400 : 409);
    }
    couponType = evaluation.coupon.type;
    couponCode = evaluation.coupon.code;
    discountInr = evaluation.discountAmount;
    if (planId && (couponType === "percentage_discount" || couponType === "fixed_amount") && discountInr > 0) {
      throw new AppError("COUPON_INELIGIBLE", "Percentage or fixed-amount coupons can only be applied to one-time purchases. Use a credits or trial coupon for recurring subscriptions.", 400);
    }
  }
  const payableInr = discountInr >= option.amountInr && discountInr > 0 ? 1 : Math.max(Math.round((option.amountInr - discountInr) * 100) / 100, 0);

  if (!razorpayConfigured()) {
    if (!env.isDemoMode) throw new AppError("PAYMENT_ERROR", "Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.", 503);
    return {
      mode: "demo",
      plan: input.plan,
      billingOption: input.billingOption,
      amountInr: payableInr,
      couponCode: couponCode ?? undefined,
      discountInr,
      payableInr,
      message: "Razorpay keys are not configured, so this is a demo activation. No money will be charged.",
    } as CheckoutSession;
  }

  const keyId = env.razorpayKeyId;
  if (!keyId) throw new AppError("PAYMENT_ERROR", "Razorpay is not configured on this server.", 503);
  const notes: Record<string, string> = {
    orgId: auth.orgId,
    plan: input.plan,
    billingOption: input.billingOption,
    email: auth.email,
    source: "getlayers_checkout",
    ...(couponCode ? { couponCode } : {}),
    ...(discountInr > 0 ? { discountInr: String(discountInr) } : {}),
  };
  const rzp = await razorpayClient();

  if (planId) {
    const subscription = await rzp.subscriptions.create({
      plan_id: planId,
      customer_notify: 1,
      quantity: 1,
      total_count: option.interval === "year" ? 10 : 120,
      notes,
    });
    await getStore().insertRow("billing_checkout_intents", {
      org_id: auth.orgId,
      user_id: auth.userId,
      intent_type: "subscription",
      provider_order_id: null,
      provider_subscription_id: String(subscription.id),
      plan_key: input.plan,
      billing_option: input.billingOption,
      package_id: null,
      amount_inr: option.amountInr,
      currency: "INR",
      coupon_code: couponCode,
      status: "pending",
      provider_payment_id: null,
      metadata: { planId, source: "checkout" },
      updated_at: nowIso(),
    });
    return {
      mode: "razorpay",
      keyId,
      kind: "subscription",
      id: String(subscription.id),
      plan: input.plan,
      billingOption: input.billingOption,
      amountInr: option.amountInr,
      ...(couponCode ? { couponCode, discountInr, payableInr: option.amountInr } : {}),
      currency: "INR",
      name: "ABHIBHIDEVELOPER Studio",
      description: `${livePlan.name} · ${option.label}`,
      prefill: { name: auth.displayName, email: auth.email },
      notes,
    };
  }

  const order = await rzp.orders.create({
    amount: Math.max(Math.round(payableInr * 100), 100),
    currency: "INR",
    receipt: `gl_${shortId(20)}`,
    notes,
  });
  await getStore().insertRow("billing_checkout_intents", {
    org_id: auth.orgId,
    user_id: auth.userId,
    intent_type: "plan_order",
    provider_order_id: String(order.id),
    provider_subscription_id: null,
    plan_key: input.plan,
    billing_option: input.billingOption,
    package_id: null,
    amount_inr: payableInr,
    currency: "INR",
    coupon_code: couponCode,
    status: "pending",
    provider_payment_id: null,
    metadata: { source: "checkout", discountInr },
    updated_at: nowIso(),
  });
  return {
    mode: "razorpay",
    keyId,
    kind: "order",
    id: String(order.id),
    plan: input.plan,
    billingOption: input.billingOption,
    amountInr: payableInr,
    ...(couponCode ? { couponCode, discountInr, payableInr } : {}),
    currency: "INR",
    name: "ABHIBHIDEVELOPER Studio",
    description: `${livePlan.name} · ${option.label}`,
    prefill: { name: auth.displayName, email: auth.email },
    notes,
  };
}

function safeEqualHex(expectedHex: string, providedHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(providedHex, "hex");
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function verifyPaymentSignature(input: { orderId?: string | undefined; subscriptionId?: string | undefined; paymentId: string; signature: string }): boolean {
  const secret = env.razorpayKeySecret;
  if (!secret) return false;
  const idPart = input.subscriptionId && !input.orderId ? input.subscriptionId : input.orderId;
  if (!idPart) return false;
  const expected = createHmac("sha256", secret).update(`${idPart}|${input.paymentId}`).digest("hex");
  return safeEqualHex(expected, input.signature);
}

export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = env.razorpayWebhookSecret;
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature);
}

async function activateSubscription(input: {
  orgId: string;
  plan: PlanId;
  billingOption: BillingOptionId;
  status?: "active";
  razorpaySubscriptionId?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  source: "checkout" | "webhook" | "reconcile" | "manual";
  suppressActivationEmail?: boolean;
}): Promise<OrganizationRow> {
  const store = getStore();
  const org = await store.requireOrg(input.orgId);
  const periodStart = input.periodStart ?? nowIso();
  const periodEnd = input.periodEnd !== undefined ? input.periodEnd : addPeriod(new Date(periodStart), input.billingOption);
  await store.recordSubscription({
    org_id: org.id,
    plan: input.plan,
    status: input.status ?? "active",
    billing_cycle: input.billingOption,
    razorpay_subscription_id: input.razorpaySubscriptionId ?? null,
    razorpay_order_id: input.razorpayOrderId ?? null,
    razorpay_payment_id: input.razorpayPaymentId ?? null,
    current_period_start: periodStart,
    current_period_end: periodEnd,
  });
  const updated = await store.updateOrgPlan({
    orgId: org.id,
    plan: input.plan,
    status: "active",
    source: "razorpay",
    periodEnd,
  });
  if (input.razorpayPaymentId) {
    const alreadyInvoiced = await store.getOne<Record<string, unknown>>("billing_invoices", { provider_payment_id: input.razorpayPaymentId });
    if (!alreadyInvoiced) {
      const { definition: liveDef, option: liveOpt } = await liveOptionFor(input.plan, input.billingOption);
      const priceInr = liveOpt.amountInr;
      await store.insertRow("billing_invoices", {
        org_id: org.id,
        user_id: null,
        provider: "razorpay",
        provider_invoice_id: null,
        provider_payment_id: input.razorpayPaymentId,
        provider_order_id: input.razorpayOrderId ?? null,
        plan_key: input.plan,
        description: `${liveDef.name} plan (${input.billingOption})`,
        amount: priceInr,
        currency: "INR",
        status: "paid",
        invoice_url: null,
        issued_at: periodStart,
        paid_at: nowIso(),
        metadata: { subscriptionId: input.razorpaySubscriptionId ?? null, source: input.source, billingOption: input.billingOption },
      });
    }
  }
  await store.writeUsage({
    org_id: org.id,
    user_id: null,
    event_type: "billing.activated",
    metadata: { plan: input.plan, billingOption: input.billingOption, source: input.source, periodEnd },
  });
  await store.writeAudit({
    org_id: org.id,
    actor_user_id: null,
    action: "billing.activated",
    resource_type: "subscription",
    resource_id: org.id,
    metadata: { plan: input.plan, billingOption: input.billingOption, source: input.source, periodEnd },
  });
  if (!input.suppressActivationEmail) {
    const { definition: liveDef, option: liveOpt } = await liveOptionFor(input.plan, input.billingOption);
    await emitBillingEmail("billing.subscription_activated", org.id, { plan_name: liveDef.name, billing_date: periodEnd ?? "", amount_paid: String(liveOpt.amountInr), cta_url: `${env.appUrl}/dashboard/billing`, billing_url: `${env.appUrl}/dashboard/billing` }, `billing.subscription_activated:${org.id}:${periodStart}:${input.plan}`);
  }
  return updated;
}

/**
 * Applies coupon redemption benefits and referral conversion after a verified
 * payment. Failures here never roll back the payment; they are audited so an
 * admin can resolve them from the control plane.
 */
async function applyPostPaymentEffects(input: {
  orgId: string;
  userId: string | null;
  plan: PlanId;
  billingOption: BillingOptionId;
  paymentId: string;
  couponCode?: string | null;
}): Promise<void> {
  const store = getStore();
  const { option } = await liveOptionFor(input.plan, input.billingOption);
  if (input.couponCode) {
    try {
      const redeemed = await redeemCoupon({
        orgId: input.orgId,
        userId: input.userId,
        code: input.couponCode,
        orderId: `payment:${input.paymentId}`,
        planId: input.plan,
        amountInr: option.amountInr,
      });
      const trialDays = Number(redeemed.benefit.trial_days ?? 0);
      if (trialDays > 0) {
        const org = await store.requireOrg(input.orgId);
        const base = org.plan_current_period_end ? Date.parse(org.plan_current_period_end) : Date.now();
        const extended = new Date(Math.max(base, Date.now()) + trialDays * 24 * 60 * 60 * 1000).toISOString();
        await store.updateOrg(input.orgId, { plan_current_period_end: extended });
        await emitBillingEmail("billing.trial_started", input.orgId, { plan_name: getPlan(input.plan).name, trial_days: String(trialDays), billing_date: extended, cta_url: `${env.appUrl}/dashboard/billing` }, `billing.trial_started:${input.paymentId}:${trialDays}`, input.userId);
      }
      await store.writeAudit({
        org_id: input.orgId,
        actor_user_id: input.userId,
        action: "billing.coupon_redeemed",
        resource_type: "coupon_redemption",
        resource_id: redeemed.redemptionId,
        metadata: { couponCode: input.couponCode, discountAmount: redeemed.discountAmount, paymentId: input.paymentId },
      });
    } catch (error) {
      await store.writeAudit({
        org_id: input.orgId,
        actor_user_id: input.userId,
        action: "billing.coupon_redemption_failed",
        resource_type: "payment",
        resource_id: input.paymentId,
        metadata: { couponCode: input.couponCode, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }
  try {
    const attributions = await store.list<Record<string, unknown>>("referral_attributions", { org_id: input.orgId, status: "pending" }, { limit: 1 });
    if (attributions.length > 0) {
      await convertReferral({
        referredOrgId: input.orgId,
        referredUserId: input.userId,
        orderId: input.paymentId,
        revenue: option.amountInr,
        currency: "INR",
        metadata: { plan: input.plan, billingOption: input.billingOption },
      });
    }
  } catch (error) {
    await store.writeAudit({
      org_id: input.orgId,
      actor_user_id: input.userId,
      action: "billing.referral_conversion_failed",
      resource_type: "payment",
      resource_id: input.paymentId,
      metadata: { error: error instanceof Error ? error.message : String(error) },
    });
  }
}

interface CheckoutIntentRow {
  id: string;
  org_id: string;
  user_id?: string | null;
  intent_type: "subscription" | "plan_order" | "credit_package";
  provider_order_id?: string | null;
  provider_subscription_id?: string | null;
  plan_key?: string | null;
  billing_option?: string | null;
  package_id?: string | null;
  amount_inr: number;
  currency: string;
  coupon_code?: string | null;
  status: "pending" | "processing" | "completed" | "failed" | "expired";
  provider_payment_id?: string | null;
  updated_at?: string | null;
  metadata?: Record<string, unknown> | null;
}

async function assertPaymentNotReused(paymentId: string, orgId: string, intentId?: string): Promise<void> {
  const store = getStore();
  const invoice = await store.getOne<Record<string, unknown>>("billing_invoices", { provider_payment_id: paymentId });
  if (invoice && String(invoice.org_id) !== orgId) {
    throw new AppError("PAYMENT_ERROR", "This payment has already been applied to another workspace.", 409);
  }
  if (invoice && invoice.provider_order_id && intentId) {
    const intent = await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { id: intentId });
    if (intent?.provider_order_id && String(invoice.provider_order_id) !== String(intent.provider_order_id)) {
      throw new AppError("PAYMENT_ERROR", "This payment has already been applied to another order.", 409);
    }
  }
  const subscription = await store.getOne<Record<string, unknown>>("subscriptions", { razorpay_payment_id: paymentId });
  if (subscription && String(subscription.org_id) !== orgId) {
    throw new AppError("PAYMENT_ERROR", "This payment has already been applied to another workspace.", 409);
  }
}

/**
 * Verifies with Razorpay that the payment is captured and matches the
 * server-created checkout intent (org, amount, currency, order/subscription).
 * The browser signature alone never proves the amount, plan or owner.
 */
async function verifyRazorpayIntentPayment(input: {
  intent: CheckoutIntentRow;
  paymentId: string;
  orderId?: string | null;
  subscriptionId?: string | null;
}): Promise<void> {
  const { intent } = input;
  const rzp = await razorpayClient();
  let payment: any;
  try {
    payment = await rzp.payments.fetch(input.paymentId);
  } catch {
    throw new AppError("PAYMENT_ERROR", "Could not verify the payment with Razorpay.", 502);
  }
  const status = String(payment?.status ?? "").toLowerCase();
  if (status !== "captured" && status !== "paid") {
    throw new AppError("PAYMENT_ERROR", "Payment is not captured yet. If money was deducted, contact support.", 400, { paymentStatus: status || "unknown" });
  }
  const currency = String(payment?.currency ?? intent.currency).toUpperCase();
  if (currency !== String(intent.currency).toUpperCase()) {
    throw new AppError("PAYMENT_ERROR", "Payment currency does not match the checkout intent.", 400);
  }
  if (input.orderId) {
    if (!payment?.order_id || String(payment.order_id) !== String(input.orderId)) {
      throw new AppError("PAYMENT_ERROR", "Payment is not bound to this order.", 400);
    }
    let order: any;
    try {
      order = await rzp.orders.fetch(input.orderId);
    } catch {
      throw new AppError("PAYMENT_ERROR", "Could not verify the order with Razorpay.", 502);
    }
    const expectedPaise = Math.round(Number(intent.amount_inr) * 100);
    if (Number(order?.amount) !== expectedPaise) {
      throw new AppError("PAYMENT_ERROR", "Payment amount does not match the checkout intent.", 400);
    }
    if (String(order?.currency ?? "").toUpperCase() !== String(intent.currency).toUpperCase()) {
      throw new AppError("PAYMENT_ERROR", "Order currency does not match the checkout intent.", 400);
    }
    if (String(order?.notes?.orgId ?? "") !== intent.org_id) {
      throw new AppError("PAYMENT_ERROR", "Order does not belong to this workspace.", 403);
    }
  }
  if (input.subscriptionId) {
    if (!payment?.subscription_id || String(payment.subscription_id) !== String(input.subscriptionId)) {
      throw new AppError("PAYMENT_ERROR", "Payment is not bound to this subscription.", 400);
    }
    let subscription: any;
    try {
      subscription = await rzp.subscriptions.fetch(input.subscriptionId);
    } catch {
      throw new AppError("PAYMENT_ERROR", "Could not verify the subscription with Razorpay.", 502);
    }
    const subStatus = String(subscription?.status ?? "").toLowerCase();
    if (!["active", "authenticated", "charged"].includes(subStatus)) {
      throw new AppError("PAYMENT_ERROR", "Subscription is not active.", 400, { subscriptionStatus: subStatus || "unknown" });
    }
    if (String(subscription?.notes?.orgId ?? "") !== intent.org_id) {
      throw new AppError("PAYMENT_ERROR", "Subscription does not belong to this workspace.", 403);
    }
    if (intent.plan_key && String(subscription?.notes?.plan ?? "") !== String(intent.plan_key)) {
      throw new AppError("PAYMENT_ERROR", "Subscription plan does not match the checkout intent.", 400);
    }
  }
}

export async function completeCheckout(input: {
  auth: AuthContext;
  plan: "pro" | "enterprise";
  billingOption: BillingOptionId;
  orderId?: string | undefined;
  subscriptionId?: string | undefined;
  paymentId: string;
  signature: string;
  couponCode?: string | undefined;
}): Promise<OrganizationRow> {
  await requireBillingProfileForPayment({
    orgId: input.auth.orgId,
    userId: input.auth.userId,
    entryPoint: "plan_checkout_verify",
    metadata: { plan: input.plan, billingOption: input.billingOption },
  });
  const store = getStore();
  const prefix = input.orderId || input.subscriptionId;
  if (!prefix) throw new AppError("PAYMENT_ERROR", "A Razorpay order or subscription id is required.", 400);
  const valid = verifyPaymentSignature({
    orderId: input.orderId,
    subscriptionId: input.subscriptionId,
    paymentId: input.paymentId,
    signature: input.signature,
  });
  if (!valid) throw new AppError("INVALID_SIGNATURE", "Payment verification failed. If money was deducted, contact support with your payment ID.", 400);
  const intent = input.orderId
    ? await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { provider_order_id: input.orderId })
    : await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { provider_subscription_id: input.subscriptionId });
  if (!intent) throw new AppError("PAYMENT_ERROR", "No matching checkout session was found. Start checkout again.", 400);
  if (String(intent.org_id) !== input.auth.orgId) {
    throw new AppError("PAYMENT_ERROR", "This payment belongs to a different workspace.", 403);
  }
  if (intent.intent_type !== "subscription" && intent.intent_type !== "plan_order") {
    throw new AppError("PAYMENT_ERROR", "Checkout session type does not match a plan purchase.", 400);
  }
  if (String(intent.plan_key ?? "") !== input.plan || String(intent.billing_option ?? "") !== input.billingOption) {
    throw new AppError("PAYMENT_ERROR", "Plan or billing option does not match the checkout session.", 400);
  }
  if (intent.status === "completed") {
    if (!intent.provider_payment_id || String(intent.provider_payment_id) === input.paymentId) {
      return store.requireOrg(input.auth.orgId);
    }
    throw new AppError("PAYMENT_ERROR", "This checkout session was already completed.", 409);
  }
  if (intent.status !== "pending") throw new AppError("PAYMENT_ERROR", "Checkout session is no longer valid.", 409);
  await assertPaymentNotReused(input.paymentId, input.auth.orgId, intent.id);
  await verifyRazorpayIntentPayment({ intent, paymentId: input.paymentId, orderId: input.orderId ?? null, subscriptionId: input.subscriptionId ?? null });
  const claimed = await store.updateRows("billing_checkout_intents", { id: intent.id, status: "pending" }, {
    status: "processing",
    provider_payment_id: input.paymentId,
    updated_at: nowIso(),
  });
  if (claimed.length === 0) {
    throw new AppError("PAYMENT_ERROR", "This checkout session was already processed.", 409);
  }
  let org: OrganizationRow;
  try {
    org = await activateSubscription({
      orgId: input.auth.orgId,
      plan: input.plan,
      billingOption: input.billingOption,
      razorpayOrderId: input.orderId ?? null,
      razorpaySubscriptionId: input.subscriptionId ?? null,
      razorpayPaymentId: input.paymentId,
      source: "checkout",
    });
    await applyPostPaymentEffects({
      orgId: input.auth.orgId,
      userId: input.auth.userId,
      plan: input.plan,
      billingOption: input.billingOption,
      paymentId: input.paymentId,
      // Coupon comes from the server-side checkout intent, never from the verify body.
      couponCode: intent.coupon_code ?? null,
    });
    await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
      status: "completed",
      updated_at: nowIso(),
    });
  } catch (error) {
    await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
      status: "pending",
      provider_payment_id: null,
      updated_at: nowIso(),
    }).catch(() => undefined);
    throw error;
  }
  const planDescription = `${getPlan(input.plan).name} plan (${input.billingOption})`;
  await handlePaymentSuccessInvoice({
    orgId: input.auth.orgId,
    userId: input.auth.userId,
    paymentId: input.paymentId,
    orderId: input.orderId ?? null,
    subscriptionId: input.subscriptionId ?? null,
    paymentKind: intent.intent_type,
    amountInr: Number(intent.amount_inr),
    currency: intent.currency,
    description: planDescription,
    items: [{ description: planDescription, quantity: 1, unitPrice: Number(intent.amount_inr), hsnSacCode: "998314" }],
    metadata: { couponCode: intent.coupon_code ?? null, source: "checkout" },
  });
  return org;
}

/** Demo-only plan switch. Never reachable when Razorpay keys are configured or demo mode is disabled. */
export async function activateDemoPlan(auth: AuthContext, plan: PlanId, billingOption: BillingOptionId): Promise<OrganizationRow> {
  if (razorpayConfigured()) throw new AppError("FORBIDDEN", "Demo activation is disabled once Razorpay is configured.", 403);
  if (!env.isDemoMode) throw new AppError("DEMO_DISABLED", "Demo activation is disabled in this environment.", 403);
  await requireBillingProfileForPayment({
    orgId: auth.orgId,
    userId: auth.userId,
    entryPoint: "demo_plan_activation",
    metadata: { plan, billingOption },
  });
  const { definition: liveDef, option } = await liveOptionFor(plan, billingOption);
  const periodEnd = addPeriod(new Date(), billingOption);
  const store = getStore();
  await store.recordSubscription({
    org_id: auth.orgId,
    plan,
    status: "active",
    billing_cycle: billingOption,
    razorpay_subscription_id: null,
    razorpay_order_id: null,
    razorpay_payment_id: null,
    current_period_start: nowIso(),
    current_period_end: periodEnd,
  });
  const org = await store.updateOrgPlan({ orgId: auth.orgId, plan, status: "active", source: "manual", periodEnd });
  await store.writeUsage({
    org_id: auth.orgId,
    user_id: auth.userId,
    event_type: "billing.demo_activated",
    metadata: { plan, billingOption, amountInr: option.amountInr },
  });
  await store.writeAudit({
    org_id: auth.orgId,
    actor_user_id: auth.userId,
    action: "billing.demo_activated",
    resource_type: "subscription",
    resource_id: auth.orgId,
    metadata: { plan, billingOption, amountInr: option.amountInr },
  });
  await emitBillingEmail("billing.subscription_activated", auth.orgId, { plan_name: liveDef.name, billing_date: periodEnd ?? "", amount_paid: `INR ${option.amountInr.toFixed(2)}`, cta_url: `${env.appUrl}/dashboard/billing`, billing_url: `${env.appUrl}/dashboard/billing` }, `billing.subscription_activated:${auth.orgId}:demo:${periodEnd ?? Date.now()}`, auth.userId);
  return org;
}

async function resolveSubscriptionContext(subEntity: any): Promise<{ orgId: string; plan: PlanId; billingOption: BillingOptionId; existing: SubscriptionRow | null } | null> {
  const store = getStore();
  const existing = subEntity?.id
    ? await store.getOne<SubscriptionRow>("subscriptions", { razorpay_subscription_id: String(subEntity.id) })
    : null;
  const notes = subEntity?.notes ?? {};
  const orgId = notes.orgId || existing?.org_id;
  if (!orgId) return null;
  const org = await store.getOrg(orgId);
  if (!org) return null;
  const candidatePlan = notes.plan ?? existing?.plan ?? org.plan;
  const plan: PlanId = candidatePlan === "pro" || candidatePlan === "enterprise" ? candidatePlan : "free";
  const candidateCycle = notes.billingOption ?? existing?.billing_cycle ?? "monthly";
  const billingOption: BillingOptionId = candidateCycle === "yearly" || candidateCycle === "lifetime" ? candidateCycle : "monthly";
  return { orgId, plan, billingOption, existing };
}

/**
 * Applies a verified Razorpay webhook payload. The webhook route handles
 * signature verification and event-level idempotency before calling this.
 */
export async function applyRazorpayWebhook(eventName: string, eventId: string, payload: any): Promise<void> {
  const store = getStore();
  const payloadNode = payload?.payload ?? {};
  const eventOrgId: string | null = null;

  switch (eventName) {
    case "subscription.updated": {
      const sub = payloadNode.subscription?.entity;
      if (!sub) throw new Error("Webhook subscription entity is missing.");
      const ctx = await resolveSubscriptionContext(sub);
      if (!ctx) throw new Error("Could not map Razorpay subscription to a workspace.");
      const status = String(sub.status ?? "active");
      if (status === "active" || status === "authenticated") {
        const periodStart = sub.current_start ? new Date(Number(sub.current_start) * 1000).toISOString() : null;
        const periodEnd = sub.current_end ? new Date(Number(sub.current_end) * 1000).toISOString() : null;
        await activateSubscription({
          orgId: ctx.orgId,
          plan: ctx.plan,
          billingOption: ctx.billingOption,
          razorpaySubscriptionId: String(sub.id),
          periodStart,
          periodEnd,
          source: "webhook",
        });
        if (ctx.existing && ctx.existing.plan !== ctx.plan) {
          await emitBillingEmail("billing.plan_changed", ctx.orgId, { plan_name: getPlan(ctx.plan).name, billing_date: periodEnd ?? "", cta_url: `${env.appUrl}/dashboard/billing` }, `billing.plan_changed:${String(sub.id)}:${eventId}`);
        }
      } else if (["cancelled", "paused", "expired", "halted"].includes(status)) {
        await store.recordSubscription({
          org_id: ctx.orgId,
          plan: ctx.plan,
          status,
          billing_cycle: ctx.billingOption,
          razorpay_subscription_id: String(sub.id),
          current_period_start: ctx.existing?.current_period_start ?? null,
          current_period_end: ctx.existing?.current_period_end ?? null,
        });
        await store.updateOrgPlan({ orgId: ctx.orgId, plan: "free", status: "active", source: "razorpay", periodEnd: null });
        await store.writeAudit({ org_id: ctx.orgId, actor_user_id: null, action: "billing.updated_downgrade", resource_type: "subscription", resource_id: String(sub.id), metadata: { eventId, status } });
        const key = status === "expired" || status === "halted" ? "billing.subscription_expired" : "billing.subscription_cancelled";
        await emitBillingEmail(key, ctx.orgId, { plan_name: getPlan(ctx.plan).name, billing_date: String(sub.current_end ? new Date(Number(sub.current_end) * 1000).toISOString() : ""), cancel_date: String(sub.current_end ? new Date(Number(sub.current_end) * 1000).toISOString() : ""), cta_url: `${env.appUrl}/dashboard/billing`, renewal_url: `${env.appUrl}/dashboard/billing` }, `${key}:${String(sub.id)}:${eventId}`);
      }
      break;
    }
    case "subscription.activated":
    case "subscription.charged":
    case "subscription.resumed": {
      const sub = payloadNode.subscription?.entity;
      if (!sub) throw new Error("Webhook subscription entity is missing.");
      const ctx = await resolveSubscriptionContext(sub);
      if (!ctx) throw new Error("Could not map Razorpay subscription to a workspace. Add notes.orgId when creating subscriptions.");
      const periodStart = sub.current_start ? new Date(Number(sub.current_start) * 1000).toISOString() : null;
      const periodEnd = sub.current_end ? new Date(Number(sub.current_end) * 1000).toISOString() : null;
      const chargedPaymentId = payloadNode.payment?.entity?.id ?? null;
      await activateSubscription({
        orgId: ctx.orgId,
        plan: ctx.plan,
        billingOption: ctx.billingOption,
        razorpaySubscriptionId: String(sub.id),
        razorpayPaymentId: chargedPaymentId,
        periodStart,
        periodEnd,
        source: "webhook",
        suppressActivationEmail: eventName === "subscription.charged",
      });
      if (chargedPaymentId && eventName === "subscription.charged") {
        const subIntent = await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { provider_subscription_id: String(sub.id) });
        if (subIntent) {
          if (String(subIntent.org_id) !== ctx.orgId) throw new AppError("PAYMENT_ERROR", "Subscription intent org mismatch.", 403);
          await assertPaymentNotReused(String(chargedPaymentId), ctx.orgId, subIntent.id);
        }
        await applyPostPaymentEffects({
          orgId: ctx.orgId,
          userId: null,
          plan: ctx.plan,
          billingOption: ctx.billingOption,
          paymentId: String(chargedPaymentId),
          couponCode: subIntent?.coupon_code ?? null,
        });
      }
      if (chargedPaymentId) {
        const paymentEntity = payloadNode.payment?.entity;
        const paidAmount = paymentEntity?.amount !== undefined && paymentEntity?.amount !== null
          ? Number(paymentEntity.amount) / 100
          : (await liveOptionFor(ctx.plan, ctx.billingOption)).option.amountInr;
        if (eventName === "subscription.charged") {
          await emitBillingEmail("billing.payment_succeeded", ctx.orgId, { plan_name: getPlan(ctx.plan).name, amount_paid: `INR ${paidAmount.toFixed(2)}`, billing_date: periodEnd ?? "", cta_url: `${env.appUrl}/dashboard/billing`, billing_url: `${env.appUrl}/dashboard/billing` }, `billing.payment_succeeded:${chargedPaymentId}`);
        }
        const subscriptionDescription = `${getPlan(ctx.plan).name} plan (${ctx.billingOption})`;
        await handlePaymentSuccessInvoice({
          orgId: ctx.orgId,
          userId: null,
          paymentId: String(chargedPaymentId),
          subscriptionId: String(sub.id),
          paymentKind: "subscription",
          amountInr: paidAmount,
          currency: String(paymentEntity?.currency ?? "INR").toUpperCase(),
          description: subscriptionDescription,
          items: [{ description: subscriptionDescription, quantity: 1, unitPrice: paidAmount, hsnSacCode: "998314" }],
          paidAt: payloadNode.payment?.entity?.created_at ? new Date(Number(payloadNode.payment.entity.created_at) * 1000).toISOString() : null,
          metadata: { source: "webhook", eventName, eventId },
        });
      }
      break;
    }
    case "subscription.cancelled":
    case "subscription.paused": {
      const sub = payloadNode.subscription?.entity;
      if (!sub) throw new Error("Webhook subscription entity is missing.");
      const ctx = await resolveSubscriptionContext(sub);
      if (!ctx) throw new Error("Could not map Razorpay subscription to a workspace.");
      const status = eventName === "subscription.cancelled" ? "cancelled" : "paused";
      await store.recordSubscription({
        org_id: ctx.orgId,
        plan: ctx.plan,
        status,
        billing_cycle: ctx.billingOption,
        razorpay_subscription_id: String(sub.id),
        current_period_start: ctx.existing?.current_period_start ?? null,
        current_period_end: ctx.existing?.current_period_end ?? null,
      });
      await store.updateOrgPlan({ orgId: ctx.orgId, plan: "free", status: "active", source: "razorpay", periodEnd: null });
      await store.writeAudit({
        org_id: ctx.orgId,
        actor_user_id: null,
        action: `billing.${status}`,
        resource_type: "subscription",
        resource_id: String(sub.id),
        metadata: { eventId, fromPlan: ctx.existing?.plan ?? null },
      });
      await emitBillingEmail("billing.subscription_cancelled", ctx.orgId, { plan_name: getPlan(ctx.plan).name, cancel_date: String(ctx.existing?.current_period_end ?? ""), cta_url: `${env.appUrl}/dashboard/billing` }, `billing.subscription_cancelled:${String(sub.id)}:${eventId}`);
      break;
    }
    case "order.paid":
    case "payment.captured": {
      const order = payloadNode.order?.entity;
      const payment = payloadNode.payment?.entity;
      const notes = order?.notes ?? payment?.notes ?? {};
      const providerOrderId = order?.id ?? payment?.order_id ?? null;
      const orgId = notes.orgId;
      const paymentId = payment?.id ?? null;
      if (!providerOrderId) break;
      const intent = await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { provider_order_id: String(providerOrderId) });
      if (!intent) {
        if (orgId) {
          await store.writeAudit({ org_id: String(orgId), actor_user_id: null, action: "billing.webhook_intent_missing", resource_type: "payment", resource_id: paymentId ? String(paymentId) : eventId, metadata: { eventId, providerOrderId } });
        }
        break;
      }
      if (orgId && String(orgId) !== String(intent.org_id)) {
        throw new AppError("PAYMENT_ERROR", "Webhook org does not match checkout intent.", 403);
      }
      const expectedPaise = Math.round(Number(intent.amount_inr) * 100);
      const paidAmount = payment?.amount ?? order?.amount;
      if (paidAmount !== undefined && paidAmount !== null && Number(paidAmount) < expectedPaise) {
        throw new AppError("PAYMENT_ERROR", "Webhook payment amount is less than checkout intent.", 400);
      }
      const paidCurrency = String(payment?.currency ?? order?.currency ?? "").toUpperCase();
      if (paidCurrency && paidCurrency !== String(intent.currency).toUpperCase()) {
        throw new AppError("PAYMENT_ERROR", "Webhook payment currency does not match checkout intent.", 400);
      }
      if (paymentId) {
        await assertPaymentNotReused(String(paymentId), String(intent.org_id), intent.id);
      }
      if (intent.status === "processing") {
        const updatedMs = Date.parse(String(intent.updated_at ?? 0));
        const stale = Number.isFinite(updatedMs) && Date.now() - updatedMs > 5 * 60 * 1000;
        if (!stale) {
          throw new AppError("CONFLICT", "Checkout intent is currently processing; retry webhook shortly.", 409);
        }
        await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
          status: "pending",
          provider_payment_id: null,
          updated_at: nowIso(),
        });
      } else if (intent.status !== "pending") {
        break;
      }
      const intentOrgId = String(intent.org_id);
      if (intent.intent_type === "credit_package" && intent.package_id) {
        const claimed = await store.updateRows("billing_checkout_intents", { id: intent.id, status: "pending" }, {
          status: "processing",
          provider_payment_id: paymentId ? String(paymentId) : null,
          updated_at: nowIso(),
        });
        if (claimed.length === 0) break;
        try {
          await fulfilCreditPackagePurchase({
            orgId: intentOrgId,
            userId: null,
            packageId: String(intent.package_id),
            orderId: String(providerOrderId),
            paymentId: paymentId ? String(paymentId) : null,
          });
          await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
            status: "completed",
            updated_at: nowIso(),
          });
        } catch (error) {
          await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
            status: "pending",
            provider_payment_id: null,
            updated_at: nowIso(),
          }).catch(() => undefined);
          throw error;
        }
        await store.writeAudit({
          org_id: intentOrgId,
          actor_user_id: null,
          action: "billing.credit_package_purchased",
          resource_type: "payment",
          resource_id: paymentId ? String(paymentId) : eventId,
          metadata: { packageId: intent.package_id, orderId: providerOrderId },
        });
        if (paymentId) {
          const credits = Number((intent.metadata as Record<string, unknown> | undefined)?.credits ?? intent.metadata ?? 0);
          if (Number.isFinite(credits) && credits > 0) {
            await emitBillingEmail("promo.credits_granted", intentOrgId, { credits_granted: String(credits), cta_url: `${env.appUrl}/dashboard/credits` }, `promo.credits_granted:${paymentId}`);
          }
          const creditDescription = Number.isFinite(credits) && credits > 0 ? `Credit package - ${credits} credits` : "Credit package purchase";
          await handlePaymentSuccessInvoice({
            orgId: intentOrgId,
            userId: intent.user_id ?? null,
            paymentId: String(paymentId),
            orderId: String(providerOrderId),
            paymentKind: "credit_package",
            amountInr: Number(intent.amount_inr),
            currency: intent.currency,
            description: creditDescription,
            items: [{ description: creditDescription, quantity: 1, unitPrice: Number(intent.amount_inr), hsnSacCode: "998314" }],
            paidAt: payment?.created_at ? new Date(Number(payment.created_at) * 1000).toISOString() : null,
            metadata: { packageId: intent.package_id, source: "webhook", eventId },
          });
        }
      } else if (intent.plan_key === "pro" || intent.plan_key === "enterprise") {
        const claimed = await store.updateRows("billing_checkout_intents", { id: intent.id, status: "pending" }, {
          status: "processing",
          provider_payment_id: paymentId ? String(paymentId) : null,
          updated_at: nowIso(),
        });
        if (claimed.length === 0) break;
        const plan: PlanId = intent.plan_key;
        const billingOption: BillingOptionId = intent.billing_option === "yearly" || intent.billing_option === "lifetime" ? intent.billing_option : "monthly";
        try {
          await activateSubscription({
            orgId: intentOrgId,
            plan,
            billingOption,
            razorpayOrderId: String(providerOrderId),
            razorpayPaymentId: paymentId ? String(paymentId) : null,
            source: "webhook",
          });
          if (paymentId) {
            await applyPostPaymentEffects({
              orgId: intentOrgId,
              userId: null,
              plan,
              billingOption,
              paymentId: String(paymentId),
              couponCode: intent.coupon_code ?? null,
            });
          }
          await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
            status: "completed",
            updated_at: nowIso(),
          });
        } catch (error) {
          await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
            status: "pending",
            provider_payment_id: null,
            updated_at: nowIso(),
          }).catch(() => undefined);
          throw error;
        }
        if (paymentId) {
          const planOrderDescription = `${getPlan(plan).name} plan (${billingOption})`;
          await handlePaymentSuccessInvoice({
            orgId: intentOrgId,
            userId: intent.user_id ?? null,
            paymentId: String(paymentId),
            orderId: String(providerOrderId),
            subscriptionId: intent.intent_type === "subscription" ? intent.provider_subscription_id ?? null : null,
            paymentKind: intent.intent_type,
            amountInr: Number(intent.amount_inr),
            currency: intent.currency,
            description: planOrderDescription,
            items: [{ description: planOrderDescription, quantity: 1, unitPrice: Number(intent.amount_inr), hsnSacCode: "998314" }],
            paidAt: payment?.created_at ? new Date(Number(payment.created_at) * 1000).toISOString() : null,
            metadata: { couponCode: intent.coupon_code ?? null, source: "webhook", eventId },
          });
        }
      }
      break;
    }
    case "payment.failed": {
      const payment = payloadNode.payment?.entity;
      const orgId = payment?.notes?.orgId;
      if (orgId) {
        await store.writeAudit({
          org_id: orgId,
          actor_user_id: null,
          action: "billing.payment_failed",
          resource_type: "payment",
          resource_id: payment?.id ?? eventId,
          metadata: { eventId, reason: payment?.error_description ?? "Payment failed", amount: payment?.amount ?? null },
        });
        await emitBillingEmail("billing.payment_failed", String(orgId), { plan_name: String(payment?.notes?.plan ?? "Pro"), amount_due: payment?.amount !== undefined ? `INR ${(Number(payment.amount) / 100).toFixed(2)}` : "", failure_reason: String(payment?.error_description ?? "Payment failed"), retry_url: `${env.appUrl}/dashboard/billing`, cta_url: `${env.appUrl}/dashboard/billing` }, `billing.payment_failed:${String(payment?.id ?? eventId)}`);
      }
      break;
    }
    default:
      await store.writeAudit({
        org_id: eventOrgId,
        actor_user_id: null,
        action: "billing.webhook_ignored",
        resource_type: "webhook",
        resource_id: eventId,
        metadata: { eventName },
      });
  }
}

export async function reconcileSubscriptions(): Promise<{ checked: number; repaired: number; discrepancies: Array<{ orgId: string; from: string; to: string }> }> {
  if (!razorpayConfigured()) return { checked: 0, repaired: 0, discrepancies: [] };
  const store = getStore();
  const subs = (await store.listAllSubscriptions()).filter((s) => s.razorpay_subscription_id && s.plan !== "free");
  const rzp = await razorpayClient();
  let repaired = 0;
  const discrepancies: Array<{ orgId: string; from: string; to: string }> = [];
  for (const record of subs) {
    let remote: any;
    try {
      remote = await rzp.subscriptions.fetch(record.razorpay_subscription_id);
    } catch {
      continue;
    }
    const remoteStatus = String(remote?.status ?? "");
    const mapped: "active" | "canceled" | "past_due" | "paused" =
      remoteStatus === "active" || remoteStatus === "authenticated" ? "active" : remoteStatus === "paused" ? "paused" : remoteStatus === "pending" || remoteStatus === "halted" ? "past_due" : "canceled";
    const org = await store.getOrg(record.org_id);
    if (!org) continue;
    if (mapped === "active") {
      const periodEnd = remote?.current_end ? new Date(Number(remote.current_end) * 1000).toISOString() : org.plan_current_period_end;
      if (org.plan !== record.plan || org.plan_status !== "active" || (periodEnd && org.plan_current_period_end !== periodEnd)) {
        discrepancies.push({ orgId: org.id, from: `${org.plan}/${org.plan_status}`, to: `${record.plan}/active` });
        await store.recordSubscription({
          org_id: org.id,
          plan: record.plan,
          status: "active",
          billing_cycle: record.billing_cycle,
          razorpay_subscription_id: record.razorpay_subscription_id,
          current_period_start: record.current_period_start,
          current_period_end: periodEnd,
        });
        await store.updateOrgPlan({ orgId: org.id, plan: record.plan, status: "active", source: "razorpay", periodEnd });
        repaired += 1;
      }
    } else if (org.plan !== "free") {
      discrepancies.push({ orgId: org.id, from: org.plan, to: "free" });
      await store.recordSubscription({
        org_id: org.id,
        plan: record.plan,
        status: mapped,
        billing_cycle: record.billing_cycle,
        razorpay_subscription_id: record.razorpay_subscription_id,
        current_period_start: record.current_period_start,
        current_period_end: record.current_period_end,
      });
      await store.updateOrgPlan({ orgId: org.id, plan: "free", status: "active", source: "razorpay", periodEnd: null });
      repaired += 1;
    }
  }
  await store.writeAudit({
    org_id: null,
    actor_user_id: null,
    action: "billing.reconciled",
    resource_type: "subscription",
    resource_id: null,
    metadata: { checked: subs.length, repaired, discrepancies },
  });
  return { checked: subs.length, repaired, discrepancies };
}

export type CreditPackageCheckout =
  | { mode: "demo"; packageId: string; credits: number; amountInr: number; message: string }
  | {
      mode: "razorpay";
      keyId: string;
      kind: "order";
      id: string;
      packageId: string;
      credits: number;
      amountInr: number;
      currency: "INR";
      name: string;
      description: string;
      prefill: { name: string; email: string };
      notes: Record<string, string>;
    };

/**
 * Starts a credit package purchase. Real Razorpay orders are created when keys
 * are configured; without keys production fails closed and local demo says so
 * without granting credits (credits are only ever granted after a verified
 * payment webhook/verification).
 */
export async function createCreditPackageCheckout(input: { auth: AuthContext; packageId: string }): Promise<CreditPackageCheckout> {
  // Secure Billing Profile Gate: blocks before any Razorpay order is created.
  await requireBillingProfileForPayment({
    orgId: input.auth.orgId,
    userId: input.auth.userId,
    entryPoint: "credits_checkout",
    metadata: { packageId: input.packageId },
  });
  const pkg = await getCreditPackage(input.packageId);
  if (!pkg) throw new AppError("NOT_FOUND", "Credit package not found.", 404);
  if (pkg.active === false) throw new AppError("CONFLICT", "This credit package is no longer available.", 409);
  const priceInr = Number(pkg.price_inr ?? 0);
  if (!Number.isFinite(priceInr) || priceInr <= 0) throw new AppError("VALIDATION_ERROR", "Credit package price is invalid.", 400);
  const credits = Math.trunc(Number(pkg.credits ?? 0) + Number(pkg.bonus_credits ?? 0));
  if (credits <= 0) throw new AppError("VALIDATION_ERROR", "Credit package has no credits.", 400);
  if (!razorpayConfigured()) {
    if (!env.isDemoMode) throw new AppError("PAYMENT_ERROR", "Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.", 503);
    return {
      mode: "demo",
      packageId: String(pkg.id),
      credits,
      amountInr: priceInr,
      message: "Razorpay keys are not configured, so credit purchases are unavailable in local demo mode. No credits were granted.",
    };
  }
  const keyId = env.razorpayKeyId;
  if (!keyId) throw new AppError("PAYMENT_ERROR", "Razorpay is not configured on this server.", 503);
  const notes: Record<string, string> = {
    orgId: input.auth.orgId,
    packageId: String(pkg.id),
    email: input.auth.email,
    source: "getlayers_credit_package",
  };
  const rzp = await razorpayClient();
  const order = await rzp.orders.create({
    amount: Math.round(priceInr * 100),
    currency: String(pkg.currency ?? "INR"),
    receipt: `glc_${shortId(20)}`,
    notes,
  });
  await getStore().insertRow("billing_checkout_intents", {
    org_id: input.auth.orgId,
    user_id: input.auth.userId,
    intent_type: "credit_package",
    provider_order_id: String(order.id),
    provider_subscription_id: null,
    plan_key: null,
    billing_option: null,
    package_id: String(pkg.id),
    amount_inr: priceInr,
    currency: String(pkg.currency ?? "INR").toUpperCase(),
    coupon_code: null,
    status: "pending",
    provider_payment_id: null,
    metadata: { credits },
    updated_at: nowIso(),
  });
  return {
    mode: "razorpay",
    keyId,
    kind: "order",
    id: String(order.id),
    packageId: String(pkg.id),
    credits,
    amountInr: priceInr,
    currency: "INR",
    name: "ABHIBHIDEVELOPER Studio",
    description: `${String(pkg.name ?? "Credit package")} · ${credits} credits`,
    prefill: { name: input.auth.displayName, email: input.auth.email },
    notes,
  };
}

/** Verifies a Razorpay credit package payment and fulfils the purchase exactly once. */
export async function verifyCreditPackagePayment(input: { auth: AuthContext; packageId: string; orderId: string; paymentId: string; signature: string }): Promise<{ ledgerId: string; credits: number; idempotent: boolean }> {
  await requireBillingProfileForPayment({
    orgId: input.auth.orgId,
    userId: input.auth.userId,
    entryPoint: "credits_checkout_verify",
    metadata: { packageId: input.packageId },
  });
  const store = getStore();
  const valid = verifyPaymentSignature({ orderId: input.orderId, paymentId: input.paymentId, signature: input.signature });
  if (!valid) throw new AppError("INVALID_SIGNATURE", "Payment verification failed. If money was deducted, contact support with your payment ID.", 400);
  const pkg = await getCreditPackage(input.packageId);
  if (!pkg) throw new AppError("NOT_FOUND", "Credit package not found.", 404);
  const intent = await store.getOne<CheckoutIntentRow>("billing_checkout_intents", { provider_order_id: input.orderId });
  if (!intent || intent.intent_type !== "credit_package") {
    throw new AppError("PAYMENT_ERROR", "No matching credit package checkout session was found.", 400);
  }
  if (String(intent.org_id) !== input.auth.orgId) {
    throw new AppError("PAYMENT_ERROR", "This payment belongs to a different workspace.", 403);
  }
  if (String(intent.package_id ?? "") !== input.packageId) {
    throw new AppError("PAYMENT_ERROR", "Credit package does not match the checkout session.", 400);
  }
  if (intent.status === "completed") {
    if (!intent.provider_payment_id || String(intent.provider_payment_id) === input.paymentId) {
      const fulfilled = await fulfilCreditPackagePurchase({ orgId: input.auth.orgId, userId: input.auth.userId, packageId: input.packageId, orderId: input.orderId, paymentId: input.paymentId });
      return fulfilled;
    }
    throw new AppError("PAYMENT_ERROR", "This checkout session was already completed.", 409);
  }
  if (intent.status !== "pending") throw new AppError("PAYMENT_ERROR", "Checkout session is no longer valid.", 409);
  await assertPaymentNotReused(input.paymentId, input.auth.orgId, intent.id);
  await verifyRazorpayIntentPayment({ intent, paymentId: input.paymentId, orderId: input.orderId, subscriptionId: null });
  const claimed = await store.updateRows("billing_checkout_intents", { id: intent.id, status: "pending" }, {
    status: "processing",
    provider_payment_id: input.paymentId,
    updated_at: nowIso(),
  });
  if (claimed.length === 0) {
    throw new AppError("PAYMENT_ERROR", "This checkout session was already processed.", 409);
  }
  let fulfilled: { ledgerId: string; credits: number; idempotent: boolean };
  try {
    fulfilled = await fulfilCreditPackagePurchase({
      orgId: input.auth.orgId,
      userId: input.auth.userId,
      packageId: input.packageId,
      orderId: input.orderId,
      paymentId: input.paymentId,
    });
    await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
      status: "completed",
      updated_at: nowIso(),
    });
  } catch (error) {
    await store.updateRows("billing_checkout_intents", { id: intent.id, status: "processing" }, {
      status: "pending",
      provider_payment_id: null,
      updated_at: nowIso(),
    }).catch(() => undefined);
    throw error;
  }
  const existingInvoice = await store.getOne<Record<string, unknown>>("billing_invoices", { provider_payment_id: input.paymentId });
  if (!existingInvoice) {
    await store.insertRow("billing_invoices", {
      org_id: input.auth.orgId,
      user_id: input.auth.userId,
      provider: "razorpay",
      provider_invoice_id: null,
      provider_payment_id: input.paymentId,
      provider_order_id: input.orderId,
      plan_key: null,
      description: `${String(pkg.name ?? "Credit package")} — ${fulfilled.credits} credits`,
      amount: Number(pkg.price_inr ?? 0),
      currency: String(pkg.currency ?? "INR"),
      status: "paid",
      invoice_url: null,
      issued_at: nowIso(),
      paid_at: nowIso(),
      metadata: { packageId: input.packageId, credits: fulfilled.credits, ledgerId: fulfilled.ledgerId },
    });
  }
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "billing.credit_package_verified",
    resource_type: "credit_package",
    resource_id: input.packageId,
    metadata: { orderId: input.orderId, paymentId: input.paymentId, credits: fulfilled.credits, ledgerId: fulfilled.ledgerId },
  });
  const verifiedDescription = `${String(pkg.name ?? "Credit package")} - ${fulfilled.credits} credits`;
  await handlePaymentSuccessInvoice({
    orgId: input.auth.orgId,
    userId: input.auth.userId,
    paymentId: input.paymentId,
    orderId: input.orderId,
    paymentKind: "credit_package",
    amountInr: Number(intent.amount_inr ?? pkg.price_inr ?? 0),
    currency: intent.currency,
    description: verifiedDescription,
    items: [{ description: verifiedDescription, quantity: 1, unitPrice: Number(intent.amount_inr ?? pkg.price_inr ?? 0), hsnSacCode: "998314" }],
    metadata: { packageId: input.packageId, credits: fulfilled.credits, ledgerId: fulfilled.ledgerId, source: "verify" },
  });
  return fulfilled;
}

export { PLAN_CATALOG, publicTemplate };
