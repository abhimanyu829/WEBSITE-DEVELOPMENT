import { getStore, nowIso } from "@getlayers/db";
import { getAdapter } from "@getlayers/connectors";
import { randomUUID } from "node:crypto";
import { AppError, type JsonObject } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { invalidateEntitlementCache, getEffectiveEntitlements, runSimulation } from "@/features/entitlements/engine";
import { grantCredits } from "@/features/credits/credits";
import { reverseCouponRedemption, listCouponCodes, listCampaigns } from "@/features/coupons/coupons";
import { listReferralFraudQueue, listReferralDisputes, resolveReferralDispute, approveHeldConversion, rejectHeldConversion, reverseReferralReward } from "@/features/referrals/referrals";
import { listDeploymentProvidersAndPools } from "@/features/deployments/orchestrator";
import { revokeConnectorConnection, listConnectorConnections } from "@/features/connectors/connectors";

function requireReason(reason: string | null | undefined, action: string): string {
  const trimmed = (reason ?? "").trim();
  if (trimmed.length < 4) throw new AppError("VALIDATION_ERROR", `A reason of at least 4 characters is required to ${action}.`, 400);
  return trimmed;
}

async function audit(input: { actorUserId: string | null; orgId?: string | null; action: string; targetType: string; targetId: string | null; reason?: string; metadata?: JsonObject }): Promise<void> {
  const store = getStore();
  await store.writeAudit({
    org_id: input.orgId ?? null,
    actor_user_id: input.actorUserId,
    action: input.action,
    resource_type: input.targetType,
    resource_id: input.targetId,
    metadata: { ...(input.metadata ?? {}), ...(input.reason ? { reason: input.reason } : {}) },
  });
}

/* ------------------------------------------------------------------ Plans */

export async function listPlanVersions(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [versions, policies, pricing] = await Promise.all([
    store.list<Record<string, unknown>>("plan_versions", {}, { orderBy: "plan_key", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("feature_plan_policies", {}, { orderBy: "feature_key", ascending: true, limit: 500 }),
    store.list<Record<string, unknown>>("plan_pricing_versions", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  const grouped = new Map<string, Array<Record<string, unknown>>>();
  for (const row of versions) {
    const key = String(row.plan_key);
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  return Array.from(grouped.entries()).map(([planKey, rows]) => ({
    planKey,
    versions: rows.sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0)),
    current: rows.filter((row) => row.active !== false).sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0] ?? rows[0] ?? null,
  }));
}

export async function createPlanVersion(input: {
  actorUserId: string | null;
  planKey: string;
  name: string;
  priceInr: number;
  billingInterval?: "month" | "year";
  trialDays?: number;
  limits: JsonObject;
  features: JsonObject;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "publish a plan version");
  if (!input.planKey.trim()) throw new AppError("VALIDATION_ERROR", "Plan key is required.", 400);
  if (!Number.isFinite(input.priceInr) || input.priceInr < 0) throw new AppError("VALIDATION_ERROR", "Price must be a non-negative number.", 400);
  const store = getStore();
  const existing = await store.list<Record<string, unknown>>("plan_versions", { plan_key: input.planKey.trim() }, { orderBy: "version", ascending: false, limit: 1 });
  const version = Number(existing[0]?.version ?? 0) + 1;
  const now = nowIso();
  const created = await store.insertRow("plan_versions", {
    plan_key: input.planKey.trim(),
    name: input.name.trim() || input.planKey.trim(),
    version,
    price_inr: Math.round(input.priceInr * 100) / 100,
    billing_interval: input.billingInterval ?? "month",
    trial_days: Math.max(Math.trunc(input.trialDays ?? 0), 0),
    limits: input.limits,
    features: input.features,
    active: true,
    effective_at: now,
    created_by: input.actorUserId,
  });
  await store.insertRow("plan_pricing_versions", {
    plan_key: input.planKey.trim(),
    version,
    price_inr: Math.round(input.priceInr * 100) / 100,
    currency: "INR",
    billing_interval: input.billingInterval ?? "month",
    effective_at: now,
    created_by: input.actorUserId,
    metadata: { reason },
  });
  await store.insertRow("configuration_change_events", {
    key: `plan:${input.planKey.trim()}`,
    before: existing[0] ?? null,
    after: created,
    actor_user_id: input.actorUserId,
  });
  await audit({ actorUserId: input.actorUserId, action: "admin.plan_version.published", targetType: "plan_version", targetId: String(created.id), reason, metadata: { planKey: input.planKey, version } });
  invalidateEntitlementCache();
  return created;
}

export async function setPlanFeaturePolicy(input: { actorUserId: string | null; featureKey: string; planKey: string; enabled: boolean; limitValue: number | null; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update a plan feature policy");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key: input.featureKey, plan_key: input.planKey });
  let row: Record<string, unknown>;
  if (existing) {
    const updated = await store.updateRows("feature_plan_policies", { id: existing.id }, { enabled: input.enabled, limit_value: input.limitValue, config: { reason, updatedAt: nowIso() } });
    row = updated[0] ?? existing;
  } else {
    row = await store.insertRow("feature_plan_policies", { feature_key: input.featureKey, plan_key: input.planKey, enabled: input.enabled, limit_value: input.limitValue, config: { reason } });
  }
  await store.insertRow("configuration_change_events", { key: `feature_plan_policy:${input.featureKey}:${input.planKey}`, before: existing ?? null, after: row, actor_user_id: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, action: "admin.plan_feature_policy.updated", targetType: "feature_plan_policy", targetId: String(row.id), reason, metadata: { featureKey: input.featureKey, planKey: input.planKey, enabled: input.enabled } });
  invalidateEntitlementCache();
  return row;
}

/* ----------------------------------------------------------- Subscriptions */

export async function listOrgSubscriptions(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [orgs, versions, events, overrides] = await Promise.all([
    store.listOrgs(),
    store.list<Record<string, unknown>>("plan_versions", { active: true }, { limit: 200 }),
    store.list<Record<string, unknown>>("subscription_events", {}, { orderBy: "created_at", ascending: false, limit: 300 }),
    store.list<Record<string, unknown>>("subscription_overrides", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  const now = Date.now();
  return orgs.map((org) => {
    const activeOverride = overrides.find((row) => row.org_id === org.id && (!row.expires_at || Date.parse(String(row.expires_at)) > now)) ?? null;
    const effectivePlan = activeOverride ? String(activeOverride.plan_key) : org.plan;
    const pinned = events.find((row) => row.org_id === org.id && row.event_type === "plan_version_pinned" && row.to_plan === effectivePlan);
    const pinnedVersion = pinned && pinned.metadata && typeof pinned.metadata === "object" ? Number((pinned.metadata as Record<string, unknown>).plan_version ?? 1) : null;
    const currentVersion = versions.find((v) => v.plan_key === effectivePlan && (pinnedVersion === null || Number(v.version) === pinnedVersion)) ?? versions.find((v) => v.plan_key === effectivePlan);
    return {
      orgId: org.id,
      name: org.name,
      slug: org.slug,
      basePlan: org.plan,
      effectivePlan,
      override: activeOverride,
      planStatus: org.plan_status,
      planSource: org.plan_source,
      periodEnd: org.plan_current_period_end,
      suspendedAt: org.suspended_at,
      pinnedVersion: currentVersion ? Number(currentVersion.version) : pinnedVersion,
      latestVersion: versions.filter((v) => v.plan_key === effectivePlan).reduce((max, v) => Math.max(max, Number(v.version ?? 0)), 0) || null,
    };
  });
}

export async function assignPlanToOrg(input: { actorUserId: string | null; orgId: string; planKey: string; reason: string; expiresAt?: string | null }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "assign a plan");
  const store = getStore();
  const org = await store.requireOrg(input.orgId);
  const versions = await store.list<Record<string, unknown>>("plan_versions", { plan_key: input.planKey, active: true }, { orderBy: "version", ascending: false, limit: 1 });
  if (versions.length === 0) throw new AppError("NOT_FOUND", `Plan ${input.planKey} has no active version.`, 404);
  const version = Number(versions[0]?.version ?? 1);
  const phase3Plans = new Set(["free", "pro", "enterprise"]);
  if (phase3Plans.has(input.planKey)) {
    await store.applyPlanOverride({ orgId: org.id, plan: input.planKey as "free" | "pro" | "enterprise", expiresAt: input.expiresAt ?? null, reason, createdBy: input.actorUserId });
  } else {
    await store.insertRow("subscription_overrides", { org_id: org.id, plan_key: input.planKey, expires_at: input.expiresAt ?? null, reason, created_by: input.actorUserId });
  }
  await store.insertRow("subscription_events", {
    org_id: org.id,
    event_type: "plan_version_pinned",
    from_plan: org.plan,
    to_plan: input.planKey,
    metadata: { plan_version: version, reason, assignedBy: input.actorUserId },
  });
  await audit({ actorUserId: input.actorUserId, orgId: org.id, action: "admin.plan.assigned", targetType: "organization", targetId: org.id, reason, metadata: { from: org.plan, to: input.planKey, version } });
  invalidateEntitlementCache();
  return { orgId: org.id, planKey: input.planKey, version };
}

export async function clearSubscriptionOverride(input: { actorUserId: string | null; orgId: string; overrideId: string; reason: string }): Promise<void> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "remove a subscription override");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("subscription_overrides", { id: input.overrideId, org_id: input.orgId });
  if (!row) throw new AppError("NOT_FOUND", "Subscription override not found.", 404);
  await store.deleteRows("subscription_overrides", { id: input.overrideId });
  await store.insertRow("subscription_events", { org_id: input.orgId, event_type: "override_removed", from_plan: String(row.plan_key), to_plan: null, metadata: { reason, removedBy: input.actorUserId } });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.subscription_override.removed", targetType: "subscription_override", targetId: input.overrideId, reason });
  invalidateEntitlementCache();
}

/* ------------------------------------------------------- Feature controls */

export async function listFeatureControls(): Promise<{
  definitions: Array<Record<string, unknown>>;
  policies: Array<Record<string, unknown>>;
  rollouts: Array<Record<string, unknown>>;
  workspaceOverrides: Array<Record<string, unknown>>;
  userOverrides: Array<Record<string, unknown>>;
  versions: Array<Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const { ensureAgentSeed } = await import("@/features/agent/bootstrap");
  await ensureAgentSeed();
  const store = getStore();
  const [definitions, policies, rollouts, workspaceOverrides, userOverrides, versions, logs] = await Promise.all([
    store.list<Record<string, unknown>>("feature_definitions", {}, { orderBy: "name", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("feature_plan_policies", {}, { orderBy: "feature_key", ascending: true, limit: 500 }),
    store.list<Record<string, unknown>>("feature_rollouts", {}, { limit: 200 }),
    store.list<Record<string, unknown>>("feature_workspace_overrides", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("feature_user_overrides", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("feature_policy_versions", {}, { orderBy: "created_at", ascending: false, limit: 50 }),
    store.list<Record<string, unknown>>("feature_evaluation_logs", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  return { definitions, policies, rollouts, workspaceOverrides, userOverrides, versions, logs };
}

export async function updateFeatureDefinition(input: { actorUserId: string | null; featureKey: string; defaultEnabled?: boolean; active?: boolean; name?: string; description?: string | null; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update a feature definition");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: input.featureKey });
  if (!existing) throw new AppError("NOT_FOUND", "Feature definition not found.", 404);
  const patch: Record<string, unknown> = { updated_by: input.actorUserId, updated_at: nowIso() };
  if (input.defaultEnabled !== undefined) {
    patch.default_enabled = input.defaultEnabled;
    patch.default_status = input.defaultEnabled ? "enabled" : "disabled";
  }
  if (input.active !== undefined) patch.active = input.active;
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  const updated = (await store.updateRows("feature_definitions", { id: existing.id }, patch))[0] ?? existing;
  await store.insertRow("feature_versions", { feature_key: input.featureKey, version: Number(updated.version ?? 1) + 1, definition: updated, created_by: input.actorUserId });
  await store.insertRow("configuration_change_events", { key: `feature_definition:${input.featureKey}`, before: existing, after: updated, actor_user_id: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, action: "admin.feature_definition.updated", targetType: "feature_definition", targetId: String(existing.id), reason, metadata: { featureKey: input.featureKey, patch } });
  invalidateEntitlementCache();
  return updated;
}

export async function setFeatureOverride(input: {
  actorUserId: string | null;
  scope: "workspace" | "user";
  orgId: string;
  userId?: string | null;
  featureKey: string;
  enabled: boolean;
  limitValue?: number | null;
  expiresAt?: string | null;
  reason: string;
}): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "set a feature override");
  if (input.scope === "user" && !input.userId) throw new AppError("VALIDATION_ERROR", "A user id is required for user overrides.", 400);
  const store = getStore();
  const table = input.scope === "workspace" ? "feature_workspace_overrides" : "feature_user_overrides";
  const row = await store.insertRow(table, {
    org_id: input.orgId,
    feature_key: input.featureKey,
    ...(input.scope === "user" ? { user_id: input.userId } : {}),
    enabled: input.enabled,
    limit_value: input.limitValue ?? null,
    expires_at: input.expiresAt ?? null,
    reason,
    created_by: input.actorUserId,
  });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: `admin.feature_${input.scope}_override.set`, targetType: table, targetId: String(row.id), reason, metadata: { featureKey: input.featureKey, enabled: input.enabled } });
  invalidateEntitlementCache();
  return row;
}

export async function deleteFeatureOverride(input: { actorUserId: string | null; scope: "workspace" | "user"; overrideId: string; reason: string }): Promise<void> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "delete a feature override");
  const store = getStore();
  const table = input.scope === "workspace" ? "feature_workspace_overrides" : "feature_user_overrides";
  const row = await store.getOne<Record<string, unknown>>(table, { id: input.overrideId });
  if (!row) throw new AppError("NOT_FOUND", "Feature override not found.", 404);
  await store.deleteRows(table, { id: input.overrideId });
  await audit({ actorUserId: input.actorUserId, orgId: String(row.org_id ?? "") || null, action: `admin.feature_${input.scope}_override.deleted`, targetType: table, targetId: input.overrideId, reason });
  invalidateEntitlementCache();
}

export async function revokeFeatureForUser(input: { actorUserId: string | null; orgId: string; userId: string; featureKey: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "revoke a feature");
  const row = await getStore().insertRow("entitlement_revocations", { org_id: input.orgId, user_id: input.userId, feature_key: input.featureKey, reason, created_by: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.feature.revoked", targetType: "entitlement_revocation", targetId: String(row.id), reason, metadata: { userId: input.userId, featureKey: input.featureKey } });
  invalidateEntitlementCache();
  return row;
}

export async function setFeatureRollout(input: { actorUserId: string | null; featureKey: string; status: "enabled" | "disabled" | "kill_switch"; rolloutPct?: number; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "change a feature rollout");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("feature_rollouts", { feature_key: input.featureKey });
  const rolloutPct = Math.max(0, Math.min(100, Math.trunc(input.rolloutPct ?? 100)));
  const row = existing
    ? (await store.updateRows("feature_rollouts", { id: existing.id }, { status: input.status, rollout_pct: rolloutPct, updated_by: input.actorUserId }))[0] ?? existing
    : await store.insertRow("feature_rollouts", { feature_key: input.featureKey, status: input.status, rollout_pct: rolloutPct, updated_by: input.actorUserId });
  await store.insertRow("configuration_change_events", { key: `feature_rollout:${input.featureKey}`, before: existing ?? null, after: row, actor_user_id: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, action: "admin.feature_rollout.updated", targetType: "feature_rollout", targetId: String(row.id), reason, metadata: { featureKey: input.featureKey, status: input.status, rolloutPct } });
  invalidateEntitlementCache();
  return row;
}

export async function snapshotFeaturePolicy(input: { actorUserId: string | null; featureKey: string; note: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "snapshot a feature policy");
  const store = getStore();
  const [definition, policies, rollout, assignments] = await Promise.all([
    store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: input.featureKey }),
    store.list<Record<string, unknown>>("feature_plan_policies", { feature_key: input.featureKey }),
    store.getOne<Record<string, unknown>>("feature_rollouts", { feature_key: input.featureKey }),
    store.list<Record<string, unknown>>("feature_policy_assignments", { feature_key: input.featureKey }),
  ]);
  const versions = await store.list<Record<string, unknown>>("feature_policy_versions", { feature_key: input.featureKey }, { orderBy: "version", ascending: false, limit: 1 });
  const version = Number(versions[0]?.version ?? 0) + 1;
  const row = await store.insertRow("feature_policy_versions", {
    feature_key: input.featureKey,
    version,
    snapshot: { definition, policies, rollout, assignments },
    created_by: input.actorUserId,
    note: input.note,
  });
  await audit({ actorUserId: input.actorUserId, action: "admin.feature_policy.snapshot", targetType: "feature_policy_version", targetId: String(row.id), reason, metadata: { featureKey: input.featureKey, version } });
  return row;
}

export async function simulatePolicyForAdmin(input: Parameters<typeof runSimulation>[0]): Promise<Awaited<ReturnType<typeof runSimulation>>> {
  const result = await runSimulation(input);
  await getStore().insertRow("feature_evaluation_logs", {
    org_id: input.orgId,
    feature_key: input.featureKey,
    user_id: input.userId ?? null,
    operation: input.operation ?? "simulator",
    decision: result.decision.allowed ? "allowed" : "denied",
    reason: result.denialReason ?? {},
    source: "simulator",
  });
  return result;
}

export async function listEffectiveEntitlementsForOrg(orgId: string, userId?: string | null): Promise<Array<Record<string, unknown>>> {
  const rows = await getEffectiveEntitlements(orgId, userId ?? null);
  return rows as unknown as Array<Record<string, unknown>>;
}

/* -------------------------------------------------------- Admin coupons */

export async function listAdminCoupons(): Promise<{ campaigns: Array<Record<string, unknown>>; coupons: Array<Record<string, unknown>>; redemptions: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const [campaigns, coupons, redemptions] = await Promise.all([
    listCampaigns(null),
    listCouponCodes(),
    getStore().list<Record<string, unknown>>("coupon_redemptions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  return { campaigns, coupons: coupons as unknown as Array<Record<string, unknown>>, redemptions };
}

export async function upsertCouponCampaign(input: { actorUserId: string | null; id?: string | null; name: string; description?: string | null; type: string; status?: string; startsAt?: string | null; endsAt?: string | null; budget?: number | null; reason?: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const store = getStore();
  const payload = {
    name: input.name.trim(),
    description: input.description ?? null,
    type: input.type,
    status: input.status ?? "draft",
    starts_at: input.startsAt ?? null,
    ends_at: input.endsAt ?? null,
    budget: input.budget ?? null,
  };
  if (!payload.name) throw new AppError("VALIDATION_ERROR", "Campaign name is required.", 400);
  let row: Record<string, unknown>;
  if (input.id) {
    const existing = await store.getOne<Record<string, unknown>>("coupon_campaigns", { id: input.id });
    if (!existing) throw new AppError("NOT_FOUND", "Campaign not found.", 404);
    row = (await store.updateRows("coupon_campaigns", { id: input.id }, payload))[0] ?? existing;
  } else {
    row = await store.insertRow("coupon_campaigns", { ...payload, created_by: input.actorUserId });
  }
  await audit({ actorUserId: input.actorUserId, action: input.id ? "admin.coupon_campaign.updated" : "admin.coupon_campaign.created", targetType: "coupon_campaign", targetId: String(row.id), metadata: { name: payload.name, status: payload.status } });
  return row;
}

export async function upsertCouponCode(input: {
  actorUserId: string | null;
  id?: string | null;
  campaignId?: string | null;
  code: string;
  type: "percentage_discount" | "fixed_amount" | "credits" | "free_trial_days";
  value: number;
  maxDiscount?: number | null;
  currency?: string;
  planKey?: string | null;
  durationDays?: number | null;
  modelIds?: string[];
  globalLimit?: number | null;
  perUserLimit?: number;
  startsAt?: string | null;
  expiresAt?: string | null;
  firstPurchaseOnly?: boolean;
  autoApply?: boolean;
  status?: string;
}): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const store = getStore();
  const code = input.code.trim().toUpperCase();
  if (!code) throw new AppError("VALIDATION_ERROR", "Coupon code is required.", 400);
  if (!Number.isFinite(input.value) || input.value < 0) throw new AppError("VALIDATION_ERROR", "Coupon value must be non-negative.", 400);
  const payload = {
    campaign_id: input.campaignId ?? null,
    code,
    type: input.type,
    value: input.value,
    max_discount: input.maxDiscount ?? null,
    currency: input.currency ?? "INR",
    plan_key: input.planKey ?? null,
    duration_days: input.durationDays ?? null,
    model_ids: input.modelIds ?? [],
    global_limit: input.globalLimit ?? null,
    per_user_limit: Math.max(1, Math.trunc(input.perUserLimit ?? 1)),
    starts_at: input.startsAt ?? null,
    expires_at: input.expiresAt ?? null,
    first_purchase_only: input.firstPurchaseOnly ?? false,
    auto_apply: input.autoApply ?? false,
    status: input.status ?? "active",
  };
  let row: Record<string, unknown>;
  if (input.id) {
    const existing = await store.getOne<Record<string, unknown>>("coupon_codes", { id: input.id });
    if (!existing) throw new AppError("NOT_FOUND", "Coupon not found.", 404);
    row = (await store.updateRows("coupon_codes", { id: input.id }, payload))[0] ?? existing;
  } else {
    const duplicate = await store.list<Record<string, unknown>>("coupon_codes", {}, { limit: 1000 });
    if (duplicate.some((c) => String(c.code).trim().toUpperCase() === code)) throw new AppError("CONFLICT", "A coupon with this code already exists.", 409);
    row = await store.insertRow("coupon_codes", payload);
  }
  await audit({ actorUserId: input.actorUserId, action: input.id ? "admin.coupon.updated" : "admin.coupon.created", targetType: "coupon_code", targetId: String(row.id), metadata: { code, type: input.type, value: input.value } });
  return row;
}

export async function setCouponRule(input: { actorUserId: string | null; couponId: string; ruleType: string; config: JsonObject }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const row = await getStore().insertRow("coupon_eligibility_rules", { coupon_id: input.couponId, rule_type: input.ruleType, config: input.config });
  await audit({ actorUserId: input.actorUserId, action: "admin.coupon_rule.created", targetType: "coupon_eligibility_rule", targetId: String(row.id), metadata: { couponId: input.couponId, ruleType: input.ruleType } });
  return row;
}

export async function disableCoupon(input: { actorUserId: string | null; couponId: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "disable a coupon");
  const store = getStore();
  const coupon = await store.getOne<Record<string, unknown>>("coupon_codes", { id: input.couponId });
  if (!coupon) throw new AppError("NOT_FOUND", "Coupon not found.", 404);
  const updated = (await store.updateRows("coupon_codes", { id: input.couponId }, { status: "disabled", metadata: { ...((coupon.metadata as Record<string, unknown> | undefined) ?? {}), disabledReason: reason } }))[0] ?? coupon;
  await audit({ actorUserId: input.actorUserId, action: "admin.coupon.disabled", targetType: "coupon_code", targetId: input.couponId, reason });
  return updated;
}

export async function reverseCouponRedemptionForAdmin(input: { actorUserId: string | null; orgId: string; redemptionId: string; reason: string }): Promise<{ reversalId: string; ledgerId: string | null }> {
  const reason = requireReason(input.reason, "reverse a coupon redemption");
  const result = await reverseCouponRedemption({ orgId: input.orgId, redemptionId: input.redemptionId, reason, actorUserId: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.coupon_redemption.reversed", targetType: "coupon_redemption", targetId: input.redemptionId, reason, metadata: { ledgerId: result.ledgerId } });
  return result;
}

/* ------------------------------------------------------ Admin referrals */

export async function getAdminReferralOverview(): Promise<{
  programs: Array<Record<string, unknown>>;
  rules: Array<Record<string, unknown>>;
  conversions: Array<Record<string, unknown>>;
  rewards: Array<Record<string, unknown>>;
  fraudQueue: Array<Record<string, unknown>>;
  disputes: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [programs, rules, conversions, rewards, fraudQueue, disputes] = await Promise.all([
    store.list<Record<string, unknown>>("referral_programs", {}, { limit: 50 }),
    store.list<Record<string, unknown>>("referral_rules", {}, { limit: 100 }),
    store.list<Record<string, unknown>>("referral_conversions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("referral_rewards", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    listReferralFraudQueue(),
    listReferralDisputes(),
  ]);
  return { programs, rules, conversions, rewards, fraudQueue, disputes };
}

export async function updateReferralProgram(input: { actorUserId: string | null; programId: string; patch: { status?: string; attributionPolicy?: "first_touch" | "last_touch"; attributionWindowDays?: number; riskThreshold?: number }; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update a referral program");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("referral_programs", { id: input.programId });
  if (!existing) throw new AppError("NOT_FOUND", "Referral program not found.", 404);
  const payload: Record<string, unknown> = {};
  if (input.patch.status !== undefined) payload.status = input.patch.status;
  if (input.patch.attributionPolicy !== undefined) payload.attribution_policy = input.patch.attributionPolicy;
  if (input.patch.attributionWindowDays !== undefined) payload.attribution_window_days = Math.max(1, Math.min(365, Math.trunc(input.patch.attributionWindowDays)));
  if (input.patch.riskThreshold !== undefined) payload.risk_threshold = Math.max(0, Math.min(100, Math.trunc(input.patch.riskThreshold)));
  const updated = (await store.updateRows("referral_programs", { id: input.programId }, payload))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, action: "admin.referral_program.updated", targetType: "referral_program", targetId: input.programId, reason, metadata: payload });
  return updated;
}

export async function adminResolveFraudConversion(input: { actorUserId: string | null; conversionId: string; decision: "approve" | "reject"; reason: string }): Promise<void> {
  const reason = requireReason(input.reason, "decide a held referral conversion");
  if (input.decision === "approve") await approveHeldConversion({ conversionId: input.conversionId, actorUserId: input.actorUserId });
  else await rejectHeldConversion({ conversionId: input.conversionId, reason, actorUserId: input.actorUserId });
}

export async function adminResolveDispute(input: { actorUserId: string | null; disputeId: string; status: "resolved" | "rejected"; resolution: string }): Promise<void> {
  const resolution = requireReason(input.resolution, "resolve a referral dispute");
  await resolveReferralDispute({ disputeId: input.disputeId, status: input.status, resolution, actorUserId: input.actorUserId });
}

export async function adminReverseReward(input: { actorUserId: string | null; rewardId: string; reason: string }): Promise<void> {
  const reason = requireReason(input.reason, "reverse a referral reward");
  await reverseReferralReward({ rewardId: input.rewardId, reason, actorUserId: input.actorUserId });
}

export async function adminMarkCashRewardPaid(input: { actorUserId: string | null; rewardId: string; reason: string; providerRef: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "mark a cash reward paid");
  if (!input.providerRef.trim()) throw new AppError("VALIDATION_ERROR", "A payout provider reference is required.", 400);
  const store = getStore();
  const reward = await store.getOne<Record<string, unknown>>("referral_rewards", { id: input.rewardId });
  if (!reward) throw new AppError("NOT_FOUND", "Reward not found.", 404);
  if (reward.reward_type !== "cash") throw new AppError("VALIDATION_ERROR", "Only cash rewards can be marked paid out.", 400);
  if (reward.status === "reversed") throw new AppError("CONFLICT", "Reward is reversed.", 409);
  const updated = (await store.updateRows("referral_rewards", { id: input.rewardId }, { status: "paid", metadata: { ...((reward.metadata as Record<string, unknown> | undefined) ?? {}), payoutRef: input.providerRef, paidBy: input.actorUserId } }))[0] ?? reward;
  await store.insertRow("referral_reward_events", { org_id: String(reward.org_id), reward_id: input.rewardId, event_type: "paid_out", metadata: { providerRef: input.providerRef, reason } });
  await audit({ actorUserId: input.actorUserId, orgId: String(reward.org_id), action: "admin.referral_reward.paid_out", targetType: "referral_reward", targetId: input.rewardId, reason, metadata: { providerRef: input.providerRef, amount: reward.amount } });
  return updated;
}

/* ------------------------------------------------------ Admin connectors */

export async function getAdminConnectorOverview(): Promise<{
  providers: Array<Record<string, unknown>>;
  connections: Array<Record<string, unknown>>;
  health: Array<Record<string, unknown>>;
  jobs: Array<Record<string, unknown>>;
  usage: Array<Record<string, unknown>>;
  configured: boolean;
  configuredProviders: string[];
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [providers, health, jobs, usage] = await Promise.all([
    store.list<Record<string, unknown>>("connector_providers", {}, { orderBy: "name", ascending: true, limit: 200 }),
    store.list<Record<string, unknown>>("connector_health_checks", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("connector_execution_jobs", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("connector_usage_events", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  const allConnections = await store.list<Record<string, unknown>>("user_connector_connections", {}, { orderBy: "created_at", ascending: false, limit: 200 });
  const withAdapters = providers.filter((p) => getAdapter(String(p.key)));
  return {
    providers,
    connections: allConnections,
    health,
    jobs,
    usage,
    configured: Boolean(readEnv("CONNECTOR_VAULT_KEY")),
    configuredProviders: withAdapters.map((p) => String(p.key)),
  };
}

export async function setConnectorProviderStatus(input: { actorUserId: string | null; key: string; status: "active" | "coming_soon" | "disabled"; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "change a connector provider status");
  const store = getStore();
  const row = await store.getOne<Record<string, unknown>>("connector_providers", { key: input.key });
  if (!row) throw new AppError("NOT_FOUND", "Connector provider not found.", 404);
  const adapter = getAdapter(input.key);
  if (input.status === "active" && (!adapter || adapter.actions.length === 0)) {
    throw new AppError("VALIDATION_ERROR", `${input.key} has no real adapter implementing auth + testConnection + actions and cannot be shown active.`, 422);
  }
  const updated = (await store.updateRows("connector_providers", { id: row.id }, { status: input.status, updated_at: nowIso() }))[0] ?? row;
  await audit({ actorUserId: input.actorUserId, action: "admin.connector_provider.status_changed", targetType: "connector_provider", targetId: String(row.id), reason, metadata: { key: input.key, status: input.status } });
  return updated;
}

export async function adminRevokeConnector(input: { actorUserId: string | null; orgId: string; connectionId: string; reason: string }): Promise<void> {
  const reason = requireReason(input.reason, "revoke a connector connection");
  await revokeConnectorConnection({ orgId: input.orgId, connectionId: input.connectionId, userId: input.actorUserId, adminOverride: true });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.connector.revoked", targetType: "connector_connection", targetId: input.connectionId, reason });
}

export async function adminListConnectionsForOrg(orgId: string): Promise<Array<Record<string, unknown>>> {
  return listConnectorConnections(orgId, { includeAllUsers: true });
}

/* --------------------------------------------------- Admin infrastructure */

export async function getAdminInfrastructure(): Promise<{
  providers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  servers: Array<Record<string, unknown>>;
  regions: Array<Record<string, unknown>>;
  capacity: Array<Record<string, unknown>>;
  alerts: Array<Record<string, unknown>>;
  incidents: Array<Record<string, unknown>>;
  suspensions: Array<Record<string, unknown>>;
  deployments: Array<Record<string, unknown>>;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [base, incidents, suspensions, deployments] = await Promise.all([
    listDeploymentProvidersAndPools("__admin__"),
    store.list<Record<string, unknown>>("operational_incidents", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_suspensions", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployments", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  const capacity = await store.list<Record<string, unknown>>("infrastructure_capacity_records", {}, { orderBy: "recorded_at", ascending: false, limit: 100 });
  const alerts = await store.list<Record<string, unknown>>("system_alerts", {}, { orderBy: "created_at", ascending: false, limit: 100 });
  void base;
  const providers = await store.list<Record<string, unknown>>("deployment_providers", {}, { orderBy: "priority", ascending: true, limit: 100 });
  const pools = await store.list<Record<string, unknown>>("infrastructure_server_pools", {}, { orderBy: "priority", ascending: true, limit: 100 });
  const servers = await store.list<Record<string, unknown>>("infrastructure_servers", {}, { orderBy: "hostname", ascending: true, limit: 100 });
  const regions = await store.list<Record<string, unknown>>("infrastructure_regions", {}, { limit: 100 });
  return { providers, pools, servers, regions, capacity, alerts, incidents, suspensions, deployments };
}

export async function updateInfrastructureServer(input: { actorUserId: string | null; serverId: string; maintenance?: boolean; status?: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update an infrastructure server");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("infrastructure_servers", { id: input.serverId });
  if (!existing) throw new AppError("NOT_FOUND", "Server not found.", 404);
  const patch: Record<string, unknown> = {};
  if (input.maintenance !== undefined) patch.maintenance = input.maintenance;
  if (input.status !== undefined) patch.status = input.status;
  const updated = (await store.updateRows("infrastructure_servers", { id: input.serverId }, patch))[0] ?? existing;
  await store.insertRow("infrastructure_health_events", { server_id: input.serverId, status: String(updated.status), detail: { maintenance: updated.maintenance, reason, actor: input.actorUserId } });
  await audit({ actorUserId: input.actorUserId, action: "admin.infrastructure_server.updated", targetType: "infrastructure_server", targetId: input.serverId, reason, metadata: patch });
  return updated;
}

export async function updateInfrastructurePool(input: { actorUserId: string | null; poolId: string; maintenance?: boolean; capacity?: number; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update a server pool");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("infrastructure_server_pools", { id: input.poolId });
  if (!existing) throw new AppError("NOT_FOUND", "Server pool not found.", 404);
  const patch: Record<string, unknown> = {};
  if (input.maintenance !== undefined) patch.maintenance = input.maintenance;
  if (input.capacity !== undefined) {
    if (!Number.isFinite(input.capacity) || input.capacity < 0) throw new AppError("VALIDATION_ERROR", "Capacity must be non-negative.", 400);
    patch.capacity = Math.trunc(input.capacity);
  }
  const updated = (await store.updateRows("infrastructure_server_pools", { id: input.poolId }, patch))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, action: "admin.infrastructure_pool.updated", targetType: "infrastructure_server_pool", targetId: input.poolId, reason, metadata: patch });
  return updated;
}

export async function updateSystemAlert(input: { actorUserId: string | null; alertId: string; status: "acknowledged" | "resolved" | "open"; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "update a system alert");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("system_alerts", { id: input.alertId });
  if (!existing) throw new AppError("NOT_FOUND", "Alert not found.", 404);
  const updated = (await store.updateRows("system_alerts", { id: input.alertId }, { status: input.status }))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, action: "admin.system_alert.updated", targetType: "system_alert", targetId: input.alertId, reason, metadata: { status: input.status } });
  return updated;
}

/* ------------------------------------------------ Admin deployments/domains */

export async function listAdminDeployments(): Promise<{ deployments: Array<Record<string, unknown>>; suspensions: Array<Record<string, unknown>>; rollbacks: Array<Record<string, unknown>>; incidents: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const store = getStore();
  const [deployments, suspensions, rollbacks, incidents] = await Promise.all([
    store.list<Record<string, unknown>>("deployments", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("deployment_suspensions", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("deployment_rollbacks", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("deployment_incidents", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  return { deployments, suspensions, rollbacks, incidents };
}

export async function suspendDeployment(input: { actorUserId: string | null; orgId: string; deploymentId: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "suspend a deployment");
  const store = getStore();
  const deployment = await store.getDeployment(input.deploymentId);
  if (!deployment || deployment.org_id !== input.orgId) throw new AppError("NOT_FOUND", "Deployment not found.", 404);
  const existing = await store.list<Record<string, unknown>>("deployment_suspensions", { deployment_id: input.deploymentId, org_id: input.orgId }, { limit: 10 });
  if (existing.some((row) => !row.lifted_at)) throw new AppError("CONFLICT", "Deployment is already suspended.", 409);
  const row = await store.insertRow("deployment_suspensions", { org_id: input.orgId, deployment_id: input.deploymentId, reason, suspended_by: input.actorUserId, lifted_at: null });
  await store.insertRow("deployment_interventions", { org_id: input.orgId, deployment_id: input.deploymentId, actor_user_id: input.actorUserId, action: "suspend", reason, metadata: {} });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.deployment.suspended", targetType: "deployment", targetId: input.deploymentId, reason });
  return row;
}

export async function liftDeploymentSuspension(input: { actorUserId: string | null; orgId: string; suspensionId: string; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "lift a deployment suspension");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("deployment_suspensions", { id: input.suspensionId, org_id: input.orgId });
  if (!existing) throw new AppError("NOT_FOUND", "Suspension not found.", 404);
  const updated = (await store.updateRows("deployment_suspensions", { id: input.suspensionId }, { lifted_at: nowIso() }))[0] ?? existing;
  await store.insertRow("deployment_interventions", { org_id: input.orgId, deployment_id: existing.deployment_id ?? null, actor_user_id: input.actorUserId, action: "lift_suspension", reason, metadata: { suspensionId: input.suspensionId } });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.deployment.suspension_lifted", targetType: "deployment_suspension", targetId: input.suspensionId, reason });
  return updated;
}

export async function listAdminDomains(): Promise<{ registeredDomains: Array<Record<string, unknown>>; customDomains: Array<Record<string, unknown>>; registrars: Array<Record<string, unknown>>; registrations: Array<Record<string, unknown>>; certificates: Array<Record<string, unknown>> }> {
  await ensureExtensionSeed();
  const store = getStore();
  const [registeredDomains, customDomains, registrars, registrations, certificates] = await Promise.all([
    store.list<Record<string, unknown>>("registered_domains", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("custom_domains", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("domain_registrar_providers", {}, { limit: 50 }),
    store.list<Record<string, unknown>>("domain_registrations", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("domain_ssl_certificates", {}, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  return { registeredDomains, customDomains, registrars, registrations, certificates };
}

export async function setRegistrarStatus(input: { actorUserId: string | null; key: string; status: "active" | "disabled"; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "change a registrar status");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("domain_registrar_providers", { key: input.key });
  if (!existing) throw new AppError("NOT_FOUND", "Registrar not found.", 404);
  const updated = (await store.updateRows("domain_registrar_providers", { id: existing.id }, { status: input.status }))[0] ?? existing;
  await audit({ actorUserId: input.actorUserId, action: "admin.registrar.status_changed", targetType: "domain_registrar_provider", targetId: String(existing.id), reason, metadata: { key: input.key, status: input.status } });
  return updated;
}

/* --------------------------------------------------- Users / promo credits */

export async function listAdminUsers(): Promise<Array<Record<string, unknown>>> {
  await ensureExtensionSeed();
  const store = getStore();
  const [profiles, memberships, orgs] = await Promise.all([
    store.list<Record<string, unknown>>("profiles", {}, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("organization_members", {}, { limit: 1000 }),
    store.list<Record<string, unknown>>("organizations", {}, { limit: 500 }),
  ]);
  void profiles;
  const profileByUser = new Map(profiles.map((p) => [String(p.id), p]));
  return memberships.map((member) => {
    const org = orgs.find((o) => o.id === member.org_id);
    const profile = profileByUser.get(String(member.user_id));
    return {
      ...member,
      displayName: profile?.display_name ?? null,
      email: profile?.email ?? null,
      orgName: org?.name ?? null,
      orgPlan: org?.plan ?? null,
      orgSuspendedAt: org?.suspended_at ?? null,
    };
  });
}

export async function adminGrantPromotionalCredits(input: { actorUserId: string | null; orgId: string; userId: string | null; amount: number; reason: string; expiresAt?: string | null }): Promise<{ ledgerId: string; idempotent: boolean }> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "grant promotional credits");
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new AppError("VALIDATION_ERROR", "Credit amount must be a positive integer.", 400);
  const store = getStore();
  await store.requireOrg(input.orgId);
  const grantId = `admin_grant:${input.orgId}:${Date.now()}:${randomUUID().slice(0, 8)}`;
  const granted = await grantCredits({
    orgId: input.orgId,
    userId: input.userId,
    amount: input.amount,
    source: "admin_grant",
    walletType: "promotional_credits",
    operationType: "admin_grant",
    operationId: grantId,
    expiresAt: input.expiresAt ?? null,
    metadata: { reason, grantedBy: input.actorUserId },
    createdBy: input.actorUserId,
  });
  await store.insertRow("promotional_credit_grants", { org_id: input.orgId, user_id: input.userId, amount: input.amount, reason, expires_at: input.expiresAt ?? null, ledger_id: granted.ledgerId, created_by: input.actorUserId });
  await audit({ actorUserId: input.actorUserId, orgId: input.orgId, action: "admin.promotional_credits.granted", targetType: "credit_ledger", targetId: granted.ledgerId, reason, metadata: { amount: input.amount, userId: input.userId } });
  return { ledgerId: granted.ledgerId, idempotent: granted.idempotent };
}

/* ------------------------------------------------------- Model pricing */

export async function createModelPricingVersion(input: { actorUserId: string | null; modelConfigId: string; inputPricePerMtok: number; outputPricePerMtok: number; reason: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const reason = requireReason(input.reason, "publish model pricing");
  if (!Number.isFinite(input.inputPricePerMtok) || !Number.isFinite(input.outputPricePerMtok) || input.inputPricePerMtok < 0 || input.outputPricePerMtok < 0) {
    throw new AppError("VALIDATION_ERROR", "Prices must be non-negative numbers.", 400);
  }
  const store = getStore();
  const model = await store.getOne<Record<string, unknown>>("ai_model_configs", { id: input.modelConfigId });
  if (!model) throw new AppError("NOT_FOUND", "Model config not found.", 404);
  const existing = await store.list<Record<string, unknown>>("model_pricing_versions", { model_config_id: input.modelConfigId }, { orderBy: "version", ascending: false, limit: 1 });
  const row = await store.insertRow("model_pricing_versions", {
    model_config_id: input.modelConfigId,
    version: Number(existing[0]?.version ?? 0) + 1,
    input_price_per_mtok: input.inputPricePerMtok,
    output_price_per_mtok: input.outputPricePerMtok,
    effective_at: nowIso(),
    created_by: input.actorUserId,
    metadata: { reason },
  });
  await audit({ actorUserId: input.actorUserId, action: "admin.model_pricing.published", targetType: "model_pricing_version", targetId: String(row.id), reason, metadata: { modelConfigId: input.modelConfigId } });
  return row;
}
