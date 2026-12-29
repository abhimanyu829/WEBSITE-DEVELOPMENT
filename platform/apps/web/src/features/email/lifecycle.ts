import { getStore, type BaseStore } from "@getlayers/db";
import { emitEmailEvent, ensureEmailSeed } from "@getlayers/email-core";

function daysUntil(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return Math.ceil((ts - nowMs) / 86_400_000);
}

async function ownerForOrg(store: BaseStore, orgId: string): Promise<{ userId: string | null; email: string | null; name: string | null }> {
  const members = await store.list<Record<string, unknown>>("organization_members", { org_id: orgId }, { limit: 50 });
  const owner = members.find((member) => member.role === "owner") ?? members.find((member) => member.role === "admin") ?? members[0];
  if (owner && typeof owner.user_id === "string") {
    const profile = await store.getProfile(owner.user_id);
    if (profile?.email) return { userId: owner.user_id, email: profile.email, name: profile.display_name ?? null };
  }
  const billing = await store.getOne<Record<string, unknown>>("billing_profiles", { org_id: orgId });
  if (billing && typeof billing.billing_email === "string" && billing.billing_email) return { userId: null, email: billing.billing_email, name: typeof billing.billing_name === "string" ? billing.billing_name : null };
  return { userId: null, email: null, name: null };
}

export interface LifecycleScanResult {
  date: string;
  emitted: Array<{ eventKey: string; idempotencyKey: string; duplicate: boolean; outboxId: string }>;
  skipped: number;
  errors: Array<{ eventKey: string; error: string }>;
}

/**
 * Daily lifecycle scan: trial ending (3/1 days), renewal reminders (7/3/1 days),
 * expired subscriptions/trials, quota warnings, exhausted/expiring credits.
 * Every event carries a stable idempotency key so repeated scans never duplicate.
 */
export async function runSubscriptionLifecycleScan(input: { store?: BaseStore; now?: Date } = {}): Promise<LifecycleScanResult> {
  await ensureEmailSeed();
  const store = input.store ?? getStore();
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const date = now.toISOString().slice(0, 10);
  const result: LifecycleScanResult = { date, emitted: [], skipped: 0, errors: [] };

  const emitOnce = async (eventKey: string, payload: Record<string, unknown>, idempotencyKey: string): Promise<void> => {
    try {
      const emitted = await emitEmailEvent(eventKey, { ...payload, idempotencyKey, skipAutomation: false });
      if (emitted.duplicate) result.skipped += 1;
      result.emitted.push({ eventKey, idempotencyKey, duplicate: emitted.duplicate, outboxId: emitted.outboxId });
    } catch (error) {
      if (error instanceof Error && /No email template/.test(error.message)) {
        result.skipped += 1;
        return;
      }
      result.errors.push({ eventKey, error: error instanceof Error ? error.message : String(error) });
    }
  };

  const orgs = await store.list<Record<string, unknown>>("organizations", {}, { orderBy: "created_at", ascending: true, limit: 2000 });
  for (const org of orgs) {
    const orgId = String(org.id);
    const plan = String(org.plan ?? "free");
    const planStatus = String(org.plan_status ?? "active");
    const owner = await ownerForOrg(store, orgId);
    if (!owner.email && !owner.userId) continue;
    const base = {
      orgId,
      userId: owner.userId,
      recipientOverride: owner.email,
      recipientName: owner.name,
      variables: {
        plan_name: plan,
        billing_date: String(org.plan_current_period_end ?? ""),
        orgId,
        userId: owner.userId ?? undefined,
      },
    };
    const days = daysUntil(typeof org.plan_current_period_end === "string" ? org.plan_current_period_end : null, nowMs);
    if (planStatus === "trialing" && days !== null) {
      if (days === 3 || days === 1) {
        await emitOnce("billing.trial_ending", { ...base, variables: { ...base.variables, days_remaining: String(days) } }, `billing.trial_ending:${orgId}:${days}:${date}`);
      } else if (days <= 0) {
        await emitOnce("billing.trial_expired", base, `billing.trial_expired:${orgId}:${date}`);
      }
    }
    if (planStatus === "active" && days !== null) {
      if ([7, 3, 1].includes(days)) {
        await emitOnce("billing.subscription_expiring", { ...base, variables: { ...base.variables, days_remaining: String(days) } }, `billing.subscription_expiring:${orgId}:${days}:${date}`);
      } else if (days < 0 && plan !== "free") {
        await emitOnce("billing.subscription_expired", base, `billing.subscription_expired:${orgId}:${date}`);
      }
    }
    if (planStatus === "past_due") {
      await emitOnce("billing.payment_failed", { ...base, variables: { ...base.variables, amount_due: "pending", failure_reason: "Payment past due" } }, `billing.payment_failed:${orgId}:${date}`);
    }
  }

  const subscriptions = await store.list<Record<string, unknown>>("subscriptions", {}, { orderBy: "updated_at", ascending: false, limit: 5000 });
  for (const subscription of subscriptions) {
    const orgId = String(subscription.org_id ?? "");
    if (!orgId) continue;
    const status = String(subscription.status ?? "");
    const owner = await ownerForOrg(store, orgId);
    if (!owner.email && !owner.userId) continue;
    const days = daysUntil(typeof subscription.current_period_end === "string" ? subscription.current_period_end : null, nowMs);
    if (days === null) continue;
    const base = {
      orgId,
      userId: owner.userId,
      recipientOverride: owner.email,
      recipientName: owner.name,
      variables: {
        plan_name: String(subscription.plan ?? "pro"),
        billing_date: String(subscription.current_period_end ?? ""),
        orgId,
        userId: owner.userId ?? undefined,
      },
    };
    if (["trialing", "trial"].includes(status) && (days === 3 || days === 1)) {
      await emitOnce("billing.trial_ending", { ...base, variables: { ...base.variables, days_remaining: String(days) } }, `billing.trial_ending:${orgId}:${days}:${date}`);
    }
    if (["trialing", "trial"].includes(status) && days <= 0) {
      await emitOnce("billing.trial_expired", base, `billing.trial_expired:${orgId}:${date}`);
    }
    if (status === "active" && [7, 3, 1].includes(days)) {
      await emitOnce("billing.subscription_expiring", { ...base, variables: { ...base.variables, days_remaining: String(days) } }, `billing.subscription_expiring:${orgId}:${days}:${date}`);
    }
    if (status === "active" && days < 0) {
      await emitOnce("billing.subscription_expired", base, `billing.subscription_expired:${orgId}:${date}`);
    }
  }

  const entitlements = await store.list<Record<string, unknown>>("entitlements", { feature: "credits" }, { limit: 5000 });
  for (const entitlement of entitlements) {
    const orgId = String(entitlement.org_id ?? "");
    const limit = Number(entitlement.limit_value ?? 0);
    const used = Number(entitlement.used_value ?? 0);
    if (!orgId || limit <= 0) continue;
    const owner = await ownerForOrg(store, orgId);
    if (!owner.email && !owner.userId) continue;
    const remaining = Math.max(0, limit - used);
    const base = {
      orgId,
      userId: owner.userId,
      recipientOverride: owner.email,
      recipientName: owner.name,
      variables: { credits_limit: String(limit), credits_remaining: String(remaining), orgId, userId: owner.userId ?? undefined },
    };
    if (used >= limit) await emitOnce("billing.credits_exhausted", base, `billing.credits_exhausted:${orgId}:${date}`);
    else if (used / limit >= 0.8) await emitOnce("product.quota_warning_80", base, `product.quota_warning_80:${orgId}:${date}`);
  }

  const allocations = await store.list<Record<string, unknown>>("credit_wallet_allocations", {}, { orderBy: "expires_at", ascending: true, limit: 5000 });
  for (const allocation of allocations) {
    const balance = Number(allocation.balance ?? 0);
    if (balance <= 0 || !allocation.expires_at) continue;
    const days = daysUntil(String(allocation.expires_at), nowMs);
    if (days === null || (days > 3 || days < 0)) continue;
    const orgId = String(allocation.org_id ?? "");
    const userId = typeof allocation.user_id === "string" ? allocation.user_id : null;
    const owner = await ownerForOrg(store, orgId);
    const profile = userId ? await store.getProfile(userId) : null;
    await emitOnce("billing.credits_expiring", {
      orgId,
      userId: userId ?? owner.userId,
      recipientOverride: profile?.email ?? owner.email,
      recipientName: profile?.display_name ?? owner.name,
      variables: { credits_remaining: String(balance), days_remaining: String(Math.max(0, days)), expiry_date: String(allocation.expires_at), orgId, userId: userId ?? undefined },
    }, `billing.credits_expiring:${String(allocation.id)}:${days}:${date}`);
  }

  return result;
}
