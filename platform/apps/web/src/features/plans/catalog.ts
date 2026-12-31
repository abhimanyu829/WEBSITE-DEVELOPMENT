import { getStore, nowIso } from "@getlayers/db";
import {
  AppError,
  formatInr,
  getPlan,
  PLAN_CATALOG,
  PLAN_IDS,
  type BillingOption,
  type FeatureKey,
  type JsonObject,
  type PlanDefinition,
  type PlanId,
} from "@getlayers/shared";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { invalidateEntitlementCache } from "@/features/entitlements/engine";

export type ManagedBillingOption = BillingOption & {
  razorpayPlanId?: string | null;
};

export type ManagedPlanDefinition = Omit<PlanDefinition, "billingOptions"> & {
  billingOptions: ManagedBillingOption[];
  managed: boolean;
  version: number | null;
  updatedAt: string | null;
};

type DisplayOverlay = {
  managed?: boolean;
  name?: string;
  eyebrow?: string;
  description?: string;
  cadenceLabel?: string;
  highlight?: boolean;
  features?: string[];
  billingOptions?: ManagedBillingOption[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const cleaned = value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
  return cleaned.length > 0 ? cleaned : fallback;
}

function readBillingOptions(value: unknown, fallback: BillingOption[]): ManagedBillingOption[] {
  if (!Array.isArray(value)) return fallback.map((option) => ({ ...option }));
  const parsed: ManagedBillingOption[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = item.id;
    const interval = item.interval;
    const amountInr = Number(item.amountInr);
    if (
      (id !== "monthly" && id !== "yearly" && id !== "lifetime") ||
      (interval !== "month" && interval !== "year" && interval !== "one_time") ||
      !Number.isFinite(amountInr) ||
      amountInr < 0
    ) {
      continue;
    }
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : id;
    const note = typeof item.note === "string" ? item.note.trim() : "";
    const razorpayPlanId =
      typeof item.razorpayPlanId === "string" && item.razorpayPlanId.trim()
        ? item.razorpayPlanId.trim()
        : null;
    parsed.push({
      id,
      label,
      amountInr: Math.round(amountInr * 100) / 100,
      interval,
      note,
      ...(razorpayPlanId ? { razorpayPlanId } : {}),
    });
  }
  return parsed.length > 0 ? parsed : fallback.map((option) => ({ ...option }));
}

function mergeLimits(rawLimits: unknown, fallback: Record<FeatureKey, number>): Record<FeatureKey, number> {
  if (!isRecord(rawLimits)) return { ...fallback };
  const merged = { ...fallback };
  for (const key of Object.keys(fallback) as FeatureKey[]) {
    const candidate = Number(rawLimits[key]);
    if (rawLimits[key] !== undefined && Number.isFinite(candidate)) {
      merged[key] = candidate;
    }
  }
  return merged;
}

function mergePlanRow(planId: PlanId, row: Record<string, unknown> | undefined): ManagedPlanDefinition {
  const base = PLAN_CATALOG[planId];
  if (!row) {
    return {
      ...base,
      billingOptions: base.billingOptions.map((option) => ({ ...option })),
      managed: false,
      version: null,
      updatedAt: null,
    };
  }
  const featuresObj = isRecord(row.features) ? row.features : {};
  const overlay = isRecord(featuresObj._display) ? (featuresObj._display as DisplayOverlay) : null;
  if (!overlay?.managed) {
    return {
      ...base,
      billingOptions: base.billingOptions.map((option) => ({ ...option })),
      managed: false,
      version: Number.isFinite(Number(row.version)) ? Number(row.version) : null,
      updatedAt: typeof row.effective_at === "string" ? row.effective_at : typeof row.created_at === "string" ? row.created_at : null,
    };
  }

  const billingOptions = planId === "free" ? [] : readBillingOptions(overlay.billingOptions, base.billingOptions);
  const rawPrice = Number(row.price_inr);
  const primaryOption = billingOptions.find((option) => option.id === "monthly") ?? billingOptions[0];
  const amountInr =
    planId === "free"
      ? Number.isFinite(rawPrice) && rawPrice >= 0
        ? Math.round(rawPrice * 100) / 100
        : 0
      : primaryOption
        ? primaryOption.amountInr
        : Number.isFinite(rawPrice) && rawPrice >= 0
          ? Math.round(rawPrice * 100) / 100
          : base.amountInr;

  const name =
    typeof overlay.name === "string" && overlay.name.trim()
      ? overlay.name.trim()
      : typeof row.name === "string" && row.name.trim()
        ? row.name.trim()
        : base.name;

  return {
    id: planId,
    name,
    eyebrow: typeof overlay.eyebrow === "string" && overlay.eyebrow.trim() ? overlay.eyebrow.trim() : base.eyebrow,
    description:
      typeof overlay.description === "string" && overlay.description.trim()
        ? overlay.description.trim()
        : base.description,
    amountInr,
    amountLabel: formatInr(amountInr),
    cadenceLabel:
      typeof overlay.cadenceLabel === "string" && overlay.cadenceLabel.trim()
        ? overlay.cadenceLabel.trim()
        : base.cadenceLabel,
    highlight: typeof overlay.highlight === "boolean" ? overlay.highlight : base.highlight,
    limits: mergeLimits(row.limits, base.limits),
    billingOptions,
    features: readStringArray(overlay.features, base.features),
    managed: true,
    version: Number.isFinite(Number(row.version)) ? Number(row.version) : null,
    updatedAt:
      typeof row.effective_at === "string"
        ? row.effective_at
        : typeof row.created_at === "string"
          ? row.created_at
          : null,
  };
}

export async function getLivePlanCatalog(): Promise<ManagedPlanDefinition[]> {
  try {
    await ensureExtensionSeed();
    const store = getStore();
    const rows = await store.list<Record<string, unknown>>(
      "plan_versions",
      { active: true },
      { orderBy: "version", ascending: false, limit: 200 },
    );
    const latestByKey = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const key = String(row.plan_key ?? "");
      if (!PLAN_IDS.includes(key as PlanId)) continue;
      if (!latestByKey.has(key)) {
        latestByKey.set(key, row);
        continue;
      }
      const existing = latestByKey.get(key)!;
      if (Number(row.version ?? 0) > Number(existing.version ?? 0)) {
        latestByKey.set(key, row);
      }
    }
    return PLAN_IDS.map((planId) => mergePlanRow(planId, latestByKey.get(planId)));
  } catch {
    return PLAN_IDS.map((planId) => mergePlanRow(planId, undefined));
  }
}

export async function getLivePlan(planId: string | null | undefined): Promise<ManagedPlanDefinition> {
  const normalized: PlanId = planId === "pro" || planId === "enterprise" ? planId : "free";
  const catalog = await getLivePlanCatalog();
  return catalog.find((item) => item.id === normalized) ?? mergePlanRow(normalized, undefined);
}

export function getDefaultPlanOptionAmount(plan: PlanId, billingOption: BillingOption["id"]): number | null {
  return getPlan(plan).billingOptions.find((option) => option.id === billingOption)?.amountInr ?? null;
}

export async function savePlanCatalogConfig(input: {
  actorUserId: string | null;
  planId: PlanId;
  name: string;
  eyebrow: string;
  description: string;
  cadenceLabel: string;
  highlight: boolean;
  amountInr: number;
  billingOptions: ManagedBillingOption[];
  features: string[];
  limits: Record<FeatureKey, number>;
  reason: string;
}): Promise<ManagedPlanDefinition> {
  await ensureExtensionSeed();
  const reason = input.reason.trim();
  if (reason.length < 4) {
    throw new AppError("VALIDATION_ERROR", "A reason of at least 4 characters is required.", 400);
  }
  if (!Number.isFinite(input.amountInr) || input.amountInr < 0) {
    throw new AppError("VALIDATION_ERROR", "Price must be a non-negative number.", 400);
  }
  const cleanedFeatures = input.features.map((item) => item.trim()).filter(Boolean);
  if (cleanedFeatures.length === 0) {
    throw new AppError("VALIDATION_ERROR", "Add at least one plan feature bullet.", 400);
  }

  const normalizedOptions: ManagedBillingOption[] =
    input.planId === "free"
      ? []
      : input.billingOptions.map((option) => ({
          id: option.id,
          label: option.label.trim() || option.id,
          amountInr: Math.round(Number(option.amountInr) * 100) / 100,
          interval: option.interval,
          note: option.note.trim(),
          ...(option.razorpayPlanId?.trim() ? { razorpayPlanId: option.razorpayPlanId.trim() } : {}),
        }));

  if (input.planId !== "free" && normalizedOptions.length === 0) {
    throw new AppError("VALIDATION_ERROR", "Paid plans require at least one billing option.", 400);
  }
  for (const option of normalizedOptions) {
    if (!Number.isFinite(option.amountInr) || option.amountInr <= 0) {
      throw new AppError("VALIDATION_ERROR", `Billing option "${option.label}" price must be greater than 0.`, 400);
    }
  }

  const primaryAmount =
    input.planId === "free"
      ? 0
      : (normalizedOptions.find((option) => option.id === "monthly") ?? normalizedOptions[0])!.amountInr;
  const primaryInterval =
    input.planId === "free"
      ? "month"
      : (normalizedOptions.find((option) => option.id === "monthly") ?? normalizedOptions[0])!.interval;

  const store = getStore();
  const existingRows = await store.list<Record<string, unknown>>(
    "plan_versions",
    { plan_key: input.planId },
    { orderBy: "version", ascending: false, limit: 1 },
  );
  const existing = existingRows[0];
  const existingFeatures = isRecord(existing?.features) ? existing.features : {};
  const existingLimits = isRecord(existing?.limits) ? existing.limits : {};
  const version = Number(existing?.version ?? 0) + 1;
  const now = nowIso();

  const mergedFeatures: JsonObject = {
    ...(existingFeatures as JsonObject),
    _display: {
      managed: true,
      name: input.name.trim(),
      eyebrow: input.eyebrow.trim(),
      description: input.description.trim(),
      cadenceLabel: input.cadenceLabel.trim(),
      highlight: input.highlight,
      features: cleanedFeatures,
      billingOptions: normalizedOptions,
    },
  };

  const mergedLimits: JsonObject = {
    ...(existingLimits as JsonObject),
    ...input.limits,
  };

  const created = await store.insertRow("plan_versions", {
    plan_key: input.planId,
    name: input.name.trim(),
    version,
    price_inr: Math.round(primaryAmount * 100) / 100,
    billing_interval: primaryInterval,
    trial_days: Number(existing?.trial_days ?? 0),
    limits: mergedLimits,
    features: mergedFeatures,
    active: true,
    effective_at: now,
    created_by: input.actorUserId,
  });

  await store.insertRow("plan_pricing_versions", {
    plan_key: input.planId,
    version,
    price_inr: Math.round(primaryAmount * 100) / 100,
    currency: "INR",
    billing_interval: primaryInterval,
    effective_at: now,
    created_by: input.actorUserId,
    metadata: { reason, billingOptions: normalizedOptions },
  });

  await store.insertRow("configuration_change_events", {
    key: `plan_catalog:${input.planId}`,
    before: existing ?? null,
    after: created,
    actor_user_id: input.actorUserId,
  });

  await store.writeAudit({
    org_id: null,
    actor_user_id: input.actorUserId,
    action: "admin.plan_catalog.updated",
    resource_type: "plan_version",
    resource_id: String(created.id),
    metadata: { planId: input.planId, version, priceInr: primaryAmount, reason },
  });

  invalidateEntitlementCache();
  return mergePlanRow(input.planId, created);
}

