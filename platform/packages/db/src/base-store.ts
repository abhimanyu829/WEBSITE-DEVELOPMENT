import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readEnv } from "@getlayers/shared/env";
import {
  AppError,
  PLAN_LIST,
  FEATURE_LABELS,
  FEATURE_KEYS,
  limitsForPlan,
  getPlan,
  slugify,
  validateProjectPath,
  aiOperationSchema,
  type AiOperation,
  type AiModelConfigRow,
  type AuditLogRow,
  type AuthContext,
  type ChatMessageRow,
  type ChatSessionRow,
  type CustomDomainRow,
  type DeploymentRow,
  type EntitlementRow,
  type FeatureFlagRow,
  type FeatureKey,
  type GenerationFeedbackRow,
  type GenerationRunRow,
  type JsonObject,
  type PlatformStatusComponentRow,
  type ProjectActivityLogRow,
  type SupportTicketRow,
  type McpApiKeyRow,
  type McpAuditStatus,
  type McpConnectionRow,
  type McpToolAuditRow,
  type ModelProvider,
  type OrganizationMemberRow,
  type OrganizationRow,
  type PlanId,
  type PlanOverrideRow,
  type PlanStatus,
  type ProfileRow,
  type ProjectFileRow,
  type ProjectFileVersionRow,
  type ProjectRow,
  type ProjectStatus,
  type SubscriptionRow,
  type TemplateFileRow,
  type TemplateRow,
  type TemplateVersionRow,
  type WebhookDlqRow,
  type WebhookEventRow,
} from "@getlayers/shared";
import { BasePrimitives, type AnyRow, type Filter, type ListOptions } from "./primitives";
import { resolveRegisteredFeature } from "./feature-policy";
import {
  buildTemplateSnapshot,
  templateSnapshotFromRow,
  type TemplateSnapshotData,
} from "./template-snapshots";

const BOOLEAN_FEATURES = new Set<FeatureKey>(["mcp_access", "premium_models"]);

export function nowIso(): string {
  return new Date().toISOString();
}

export function monthWindow(date = new Date()): { start: string; end: string } {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0));
  return { start: start.toISOString(), end: end.toISOString() };
}

export function hashMcpKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function uniqueSlug(base: string, existing: Set<string>): string {
  const root = slugify(base);
  if (!existing.has(root)) return root;
  for (let i = 2; i < 500; i += 1) {
    const candidate = `${root}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${root}-${randomBytes(3).toString("hex")}`;
}

export interface ApplyFileOperationsInput {
  orgId: string;
  projectId: string;
  userId: string | null;
  promptMessageId: string | null;
  createdByAi: boolean;
  operations: AiOperation[];
}

export interface ChangedFile {
  path: string;
  before: string | null;
  after: string | null;
  op: string;
  summary: string;
}

/**
 * Domain store shared by the local JSON adapter and the Supabase Postgres
 * adapter. Business rules, entitlement math, file versioning and audit
 * logging live here once so every surface (web, MCP, worker) behaves the same.
 */
export abstract class BaseStore extends BasePrimitives {
  abstract readonly backend: "local" | "supabase";
  private readonly entitlementLocks = new Map<string, Promise<void>>();

  private async withEntitlementLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.entitlementLocks.get(key) ?? Promise.resolve();
    const chained = prior.catch(() => undefined).then(fn);
    const settled = chained.then(() => undefined, () => undefined);
    this.entitlementLocks.set(key, settled);
    try {
      return await chained;
    } finally {
      if (this.entitlementLocks.get(key) === settled) this.entitlementLocks.delete(key);
    }
  }

  async list<T = AnyRow>(table: string, filter: Filter = {}, options: ListOptions = {}): Promise<T[]> {
    let rows = await this.select(table, filter);
    if (options.orderBy) {
      const key = options.orderBy;
      const dir = options.ascending === false ? -1 : 1;
      rows = [...rows].sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return av > bv ? dir : -dir;
      });
    }
    if (typeof options.limit === "number") rows = rows.slice(0, options.limit);
    return rows as T[];
  }

  async getOne<T = AnyRow>(table: string, filter: Filter): Promise<T | null> {
    const rows = await this.select(table, filter);
    return (rows[0] as T | undefined) ?? null;
  }

  async count(table: string, filter: Filter = {}): Promise<number> {
    const rows = await this.select(table, filter);
    return rows.length;
  }

  // ---------------------------------------------------------------------------
  // Workspace, identity & entitlements
  // ---------------------------------------------------------------------------

  async getOrg(orgId: string): Promise<OrganizationRow | null> {
    return this.getOne<OrganizationRow>("organizations", { id: orgId });
  }

  async requireOrg(orgId: string): Promise<OrganizationRow> {
    const org = await this.getOrg(orgId);
    if (!org) throw new AppError("NOT_FOUND", "Workspace not found.", 404);
    return org;
  }

  async listOrgs(): Promise<OrganizationRow[]> {
    return this.list<OrganizationRow>("organizations", {}, { orderBy: "created_at", ascending: true });
  }

  async getProfile(userId: string): Promise<ProfileRow | null> {
    return this.getOne<ProfileRow>("profiles", { id: userId });
  }

  async listMemberships(orgId: string): Promise<OrganizationMemberRow[]> {
    return this.list<OrganizationMemberRow>("organization_members", { org_id: orgId }, { orderBy: "created_at" });
  }

  async getMemberProfiles(orgId: string): Promise<Array<{ membership: OrganizationMemberRow; profile: ProfileRow | null }>> {
    const memberships = await this.listMemberships(orgId);
    const out: Array<{ membership: OrganizationMemberRow; profile: ProfileRow | null }> = [];
    for (const membership of memberships) {
      out.push({ membership, profile: await this.getProfile(membership.user_id) });
    }
    return out;
  }

  async ensureIdentity(input: {
    clerkUserId: string;
    email: string;
    displayName: string;
    avatarUrl?: string | null;
    clerkOrgId: string;
    orgName: string;
    role?: "owner" | "admin" | "member";
  }): Promise<{ userId: string; orgId: string }> {
    let profile = await this.getOne<ProfileRow>("profiles", { clerk_user_id: input.clerkUserId });
    if (!profile) {
      try {
        profile = await this.insert<ProfileRow>("profiles", {
          clerk_user_id: input.clerkUserId,
          email: input.email,
          display_name: input.displayName,
          avatar_url: input.avatarUrl ?? null,
          is_platform_admin: false,
          updated_at: nowIso(),
        } as AnyRow);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/duplicate key|23505/i.test(msg)) throw err;
        profile = await this.getOne<ProfileRow>("profiles", { clerk_user_id: input.clerkUserId });
        if (!profile) throw err;
      }
    }
    let org = await this.getOne<OrganizationRow>("organizations", { clerk_org_id: input.clerkOrgId });
    if (!org) {
      const existingSlugs = new Set((await this.listOrgs()).map((o) => o.slug));
      const slug = uniqueSlug(input.orgName || "workspace", existingSlugs);
      try {
        org = await this.insert<OrganizationRow>("organizations", {
          clerk_org_id: input.clerkOrgId,
          name: input.orgName || "My workspace",
          slug,
          plan: "free",
          plan_status: "active",
          plan_source: "system",
          plan_current_period_end: null,
          suspended_at: null,
          updated_at: nowIso(),
        } as AnyRow);
        await this.recordSubscription({
          org_id: org.id,
          plan: "free",
          status: "active",
          billing_cycle: "forever",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/duplicate key|23505/i.test(msg)) throw err;
        org = await this.getOne<OrganizationRow>("organizations", { clerk_org_id: input.clerkOrgId });
        if (!org) throw err;
      }
    }
    const membership = await this.getOne<OrganizationMemberRow>("organization_members", {
      org_id: org.id,
      user_id: profile.id,
    });
    if (!membership) {
      await this.insert<OrganizationMemberRow>("organization_members", {
        org_id: org.id,
        user_id: profile.id,
        role: input.role ?? "owner",
      } as AnyRow);
    }
    const entitlements = await this.list<EntitlementRow>("entitlements", { org_id: org.id });
    if (entitlements.length === 0) await this.materializeEntitlements(org.id, org.plan);
    return { userId: profile.id, orgId: org.id };
  }

  async updateOrg(orgId: string, patch: Partial<OrganizationRow>): Promise<OrganizationRow> {
    const rows = await this.update<OrganizationRow>("organizations", { id: orgId }, { ...patch, updated_at: nowIso() });
    if (!rows[0]) throw new AppError("NOT_FOUND", "Workspace not found.", 404);
    return rows[0];
  }

  async updateOrgPlan(input: {
    orgId: string;
    plan: PlanId;
    status?: PlanStatus;
    source?: "system" | "razorpay" | "manual";
    periodEnd?: string | null;
  }): Promise<OrganizationRow> {
    const org = await this.requireOrg(input.orgId);
    const updated = await this.updateOrg(org.id, {
      plan: input.plan,
      plan_status: input.status ?? "active",
      plan_source: input.source ?? org.plan_source,
      plan_current_period_end: input.periodEnd !== undefined ? input.periodEnd : org.plan_current_period_end,
    });
    await this.materializeEntitlements(org.id, input.plan);
    await this.writeAudit({
      org_id: org.id,
      actor_user_id: null,
      action: "plan.changed",
      resource_type: "organization",
      resource_id: org.id,
      metadata: { from: org.plan, to: input.plan, source: input.source ?? "system", status: input.status ?? "active" },
    });
    return updated;
  }

  async materializeEntitlements(orgId: string, plan: PlanId): Promise<EntitlementRow[]> {
    const limits = limitsForPlan(plan);
    const { start, end } = monthWindow();
    const existingRows = await this.list<EntitlementRow>("entitlements", { org_id: orgId });
    const existing = new Map(existingRows.map((row) => [row.feature, row]));
    const activeProjects = await this.countActiveProjects(orgId);
    const out: EntitlementRow[] = [];
    for (const feature of FEATURE_KEYS) {
      const current = existing.get(feature);
      const samePeriod = current?.period_start === start;
      let used = samePeriod ? current?.used_value ?? 0 : 0;
      if (feature === "project_limit") used = activeProjects;
      const row: EntitlementRow = {
        org_id: orgId,
        feature,
        limit_value: limits[feature],
        used_value: used,
        period_start: start,
        period_end: end,
        updated_at: nowIso(),
      };
      if (current) {
        await this.update<EntitlementRow>("entitlements", { org_id: orgId, feature }, { ...row });
      } else {
        try {
          await this.insert<EntitlementRow>("entitlements", { ...row });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/duplicate key|23505/i.test(msg)) throw err;
          await this.update<EntitlementRow>("entitlements", { org_id: orgId, feature }, { ...row });
        }
      }
      out.push(row);
    }
    return out;
  }

  async getEntitlements(orgId: string): Promise<EntitlementRow[]> {
    const org = await this.requireOrg(orgId);
    const { start, end } = monthWindow();
    let rows = await this.list<EntitlementRow>("entitlements", { org_id: orgId });
    if (rows.length === 0 || rows.some((row) => row.period_start !== start) || rows.some((row) => row.period_end !== end)) {
      rows = await this.materializeEntitlements(orgId, org.plan);
    }
    const overrides = (await this.list<PlanOverrideRow>("plan_overrides", { org_id: orgId })).filter((row) => {
      if (!row.expires_at) return true;
      return new Date(row.expires_at).getTime() > Date.now();
    });
    rows = await Promise.all(
      rows.map(async (row) => {
        let next = row;
        for (const ov of overrides) {
          if (ov.feature === row.feature && ov.limit_value !== null) {
            next = { ...next, limit_value: ov.limit_value };
          }
        }
        if (row.feature === "project_limit") {
          const active = await this.countActiveProjects(orgId);
          if (active !== row.used_value) {
            await this.update<EntitlementRow>(
              "entitlements",
              { org_id: orgId, feature: "project_limit" },
              { used_value: active, updated_at: nowIso() },
            );
            next = { ...next, used_value: active, updated_at: nowIso() };
          }
        }
        return next;
      }),
    );
    return rows;
  }

  async checkEntitlement(orgId: string, feature: FeatureKey, amount = 1): Promise<EntitlementRow> {
    const org = await this.requireOrg(orgId);
    if (org.suspended_at) throw new AppError("FORBIDDEN", "This workspace is suspended. Contact support.", 403);
    const rows = await this.getEntitlements(orgId);
    const row = rows.find((item) => item.feature === feature);
    const label = FEATURE_LABELS[feature] ?? feature;
    if (!row) throw new AppError("ENTITLEMENT_REQUIRED", `${label} is not enabled for this workspace.`, 402);

    // Phase 17 delegation: only engages when feature_definitions has a row for this key.
    // When the policy engine is not seeded/enabled this returns null and Phase 3 behavior below is unchanged.
    const policy = await resolveRegisteredFeature(this, { orgId, featureKey: feature, ...(amount !== 1 ? { amount } : {}) });
    if (policy) {
      if (!policy.allowed) {
        throw new AppError(
          "FEATURE_RESTRICTED",
          policy.reason?.requiredPlans.length
            ? `${label} is not available on the ${getPlan(org.plan).name} plan. Upgrade to ${policy.reason.requiredPlans.join(", ")}.`
            : `${label} is currently restricted for this workspace.`,
          403,
          { feature, used: row.used_value, limit: row.limit_value, plan: org.plan, source: policy.source, ...(policy.reason ?? {}) },
        );
      }
      const effectiveLimit = policy.limit === null ? row.limit_value : policy.limit < 0 ? Number.POSITIVE_INFINITY : policy.limit;
      const allowed = BOOLEAN_FEATURES.has(feature)
        ? effectiveLimit >= 1
        : effectiveLimit > 0 && row.used_value + amount <= effectiveLimit;
      if (!allowed) {
        throw new AppError(
          "ENTITLEMENT_REQUIRED",
          `You have reached the ${label.toLowerCase()} limit on the ${getPlan(org.plan).name} plan. Upgrade to continue.`,
          402,
          { feature, used: row.used_value, limit: effectiveLimit, plan: org.plan, source: policy.source },
        );
      }
      return { ...row, limit_value: Number.isFinite(effectiveLimit) ? effectiveLimit : -1 };
    }

    const allowed = BOOLEAN_FEATURES.has(feature)
      ? row.limit_value >= 1
      : row.limit_value > 0 && row.used_value + amount <= row.limit_value;
    if (!allowed) {
      throw new AppError(
        "ENTITLEMENT_REQUIRED",
        `You have reached the ${label.toLowerCase()} limit on the ${getPlan(org.plan).name} plan. Upgrade to continue.`,
        402,
        { feature, used: row.used_value, limit: row.limit_value, plan: org.plan },
      );
    }
    return row;
  }

  async consumeEntitlement(orgId: string, feature: FeatureKey, amount = 1): Promise<EntitlementRow> {
    if (BOOLEAN_FEATURES.has(feature)) return this.checkEntitlement(orgId, feature, amount);
    if (feature === "project_limit") {
      return this.withEntitlementLock(`${orgId}:${feature}`, async () => {
        await this.checkEntitlement(orgId, feature, amount);
        await this.syncProjectUsage(orgId);
        return this.checkEntitlement(orgId, feature, 0);
      });
    }
    return this.withEntitlementLock(`${orgId}:${feature}`, async () => {
      const row = await this.checkEntitlement(orgId, feature, amount);
      const updated = await this.update<EntitlementRow>(
        "entitlements",
        { org_id: orgId, feature },
        { used_value: Number(row.used_value) + amount, updated_at: nowIso() },
      );
      return updated[0] ?? row;
    });
  }

  /** Refunds a previously reserved entitlement atomically without ever going below zero. */
  async refundEntitlement(orgId: string, feature: FeatureKey, amount = 1): Promise<EntitlementRow> {
    if (!Number.isFinite(amount) || amount <= 0) throw new AppError("VALIDATION_ERROR", "Refund amount must be positive.", 400);
    await this.requireOrg(orgId);
    const existing = await this.getOne<EntitlementRow>("entitlements", { org_id: orgId, feature });
    if (!existing) throw new AppError("ENTITLEMENT_REQUIRED", `${FEATURE_LABELS[feature] ?? feature} is not enabled for this workspace.`, 402);
    if (BOOLEAN_FEATURES.has(feature) || feature === "project_limit") return existing;
    return this.withEntitlementLock(`${orgId}:${feature}`, async () => {
      const current = (await this.getOne<EntitlementRow>("entitlements", { org_id: orgId, feature })) ?? existing;
      const nextUsed = Math.max(0, Number(current.used_value) - Math.trunc(amount));
      const updated = await this.update<EntitlementRow>(
        "entitlements",
        { org_id: orgId, feature },
        { used_value: nextUsed, updated_at: nowIso() },
      );
      return updated[0] ?? { ...current, used_value: nextUsed };
    });
  }

  async syncProjectUsage(orgId: string): Promise<void> {
    const active = await this.countActiveProjects(orgId);
    const existing = await this.getOne<EntitlementRow>("entitlements", { org_id: orgId, feature: "project_limit" });
    if (existing) {
      await this.update<EntitlementRow>(
        "entitlements",
        { org_id: orgId, feature: "project_limit" },
        { used_value: active, updated_at: nowIso() },
      );
    }
  }

  async countActiveProjects(orgId: string): Promise<number> {
    const projects = await this.select("projects", { org_id: orgId });
    const active = projects.filter((p) => p.status !== "archived" && !p.archived_at);
    const seenTemplates = new Set<string>();
    let count = 0;
    for (const p of active) {
      if (typeof p.template_id === "string" && p.template_id.length > 0) {
        if (seenTemplates.has(p.template_id)) continue;
        seenTemplates.add(p.template_id);
      }
      count += 1;
    }
    return count;
  }

  async listPlanOverrides(orgId: string): Promise<PlanOverrideRow[]> {
    return this.list<PlanOverrideRow>("plan_overrides", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async applyPlanOverride(input: {
    orgId: string;
    plan?: PlanId;
    feature?: FeatureKey;
    limitValue?: number;
    expiresAt?: string | null;
    reason: string;
    createdBy: string | null;
  }): Promise<{ org: OrganizationRow; override: PlanOverrideRow }> {
    const org = await this.requireOrg(input.orgId);
    let updatedOrg = org;
    if (input.plan) {
      updatedOrg = await this.updateOrgPlan({
        orgId: org.id,
        plan: input.plan,
        source: "manual",
        status: "active",
        periodEnd: input.expiresAt ?? null,
      });
    }
    const override = await this.insert<PlanOverrideRow>("plan_overrides", {
      org_id: org.id,
      plan: input.plan ?? null,
      feature: input.feature ?? null,
      limit_value: input.limitValue ?? null,
      expires_at: input.expiresAt ?? null,
      reason: input.reason,
      created_by: input.createdBy,
    } as AnyRow);
    if (input.plan) await this.materializeEntitlements(org.id, input.plan);
    await this.writeAudit({
      org_id: org.id,
      actor_user_id: input.createdBy,
      action: "plan.override",
      resource_type: "organization",
      resource_id: org.id,
      metadata: { plan: input.plan ?? null, feature: input.feature ?? null, limit: input.limitValue ?? null, reason: input.reason },
    });
    return { org: updatedOrg, override };
  }

  // ---------------------------------------------------------------------------
  // Templates
  // ---------------------------------------------------------------------------

  async listTemplates(options: { publishedOnly?: boolean; search?: string; category?: string; limit?: number } = {}): Promise<TemplateRow[]> {
    let rows = await this.list<TemplateRow>("templates", {}, { orderBy: "created_at", ascending: false });
    if (options.publishedOnly) rows = rows.filter((t) => t.is_published);
    if (options.category && options.category !== "All") rows = rows.filter((t) => t.category === options.category);
    if (options.search) {
      const q = options.search.toLowerCase();
      rows = rows.filter((t) =>
        [t.title, t.description, t.category, t.prompt_text, ...(t.tags ?? [])].join(" ").toLowerCase().includes(q),
      );
    }
    rows = [...rows].sort((a, b) => Number(b.is_featured) - Number(a.is_featured));
    if (options.limit) rows = rows.slice(0, options.limit);
    return rows;
  }

  async getTemplate(id: string): Promise<TemplateRow | null> {
    return this.getOne<TemplateRow>("templates", { id });
  }

  async getTemplateBySlug(slug: string): Promise<TemplateRow | null> {
    return this.getOne<TemplateRow>("templates", { slug });
  }

  async getTemplateFiles(templateId: string): Promise<TemplateFileRow[]> {
    const files = await this.list<TemplateFileRow>("template_files", { template_id: templateId });
    return files.sort((a, b) => (a.path === "index.html" ? -1 : b.path === "index.html" ? 1 : a.path.localeCompare(b.path)));
  }

  async listTemplateVersions(templateId: string): Promise<TemplateVersionRow[]> {
    const rows = await this.list<TemplateVersionRow>("template_versions", { template_id: templateId }, { orderBy: "version", ascending: false });
    return rows;
  }

  /**
   * Records an immutable snapshot for a template version. Re-calling for an
   * existing version never overwrites the stored snapshot: published template
   * versions are append-only.
   */
  async recordTemplateVersion(
    template: TemplateRow,
    files: Array<{ path: string; content: string }>,
    version: number,
    userId: string | null,
  ): Promise<TemplateVersionRow> {
    const existing = await this.getOne<TemplateVersionRow>("template_versions", { template_id: template.id, version });
    if (existing && templateSnapshotFromRow(existing)) return existing;
    const snapshot = buildTemplateSnapshot(template, files, version);
    const row = await this.insert<TemplateVersionRow>("template_versions", {
      template_id: template.id,
      version,
      snapshot: snapshot as unknown as AnyRow,
      build_status: template.build_status,
      created_by: userId,
    } as AnyRow);
    return row ?? existing ?? ({ id: "", template_id: template.id, version, snapshot: snapshot as unknown as AnyRow, build_status: template.build_status, created_by: userId } as unknown as TemplateVersionRow);
  }

  /** Returns the latest immutable snapshot, lazily freezing legacy/seed templates once. */
  async ensureLatestTemplateSnapshot(templateId: string): Promise<{ versionRow: TemplateVersionRow; snapshot: TemplateSnapshotData } | null> {
    const template = await this.getTemplate(templateId);
    if (!template) return null;
    const versions = await this.listTemplateVersions(templateId);
    for (const row of versions) {
      const parsed = templateSnapshotFromRow(row);
      if (parsed) return { versionRow: row, snapshot: parsed };
    }
    const templateFiles = await this.getTemplateFiles(templateId);
    const files = templateFiles.length > 0 ? templateFiles.map((f) => ({ path: f.path, content: f.content })) : [{ path: "index.html", content: template.prompt_text }];
    const versionRow = await this.recordTemplateVersion(template, files, template.version ?? 1, template.created_by ?? null);
    const snapshot = templateSnapshotFromRow(versionRow);
    if (!snapshot) return null;
    return { versionRow, snapshot };
  }

  async createTemplate(
    input: {
      title: string;
      slug?: string;
      description: string;
      category: string;
      framework: string;
      tier: "free" | "pro" | "enterprise";
      thumbnail_url?: string | null;
      prompt_text: string;
      tags: string[];
      source_html: string;
      files?: { path: string; content: string }[];
      is_published?: boolean;
      is_featured?: boolean;
      build_status?: "pending" | "passed" | "failed";
      build_log?: string | null;
      org_id?: string | null;
    },
    userId: string | null,
  ): Promise<{ template: TemplateRow; files: TemplateFileRow[] }> {
    const existingSlugs = new Set((await this.list<TemplateRow>("templates")).map((t) => t.slug));
    const slug = input.slug ? slugify(input.slug) : uniqueSlug(input.title, existingSlugs);
    if (existingSlugs.has(slug)) throw new AppError("CONFLICT", "A template with this slug already exists.", 409);
    const buildStatus = input.build_status ?? "pending";
    const isPublished = Boolean(input.is_published) && buildStatus === "passed";
    const template = await this.insert<TemplateRow>("templates", {
      org_id: input.org_id ?? null,
      slug,
      title: input.title,
      description: input.description,
      category: input.category,
      framework: input.framework,
      tier: input.tier,
      thumbnail_url: input.thumbnail_url ?? null,
      source_bundle_key: null,
      prompt_text: input.prompt_text,
      tags: input.tags,
      build_status: buildStatus,
      build_log: input.build_log ?? null,
      version: 1,
      is_published: isPublished,
      is_featured: Boolean(input.is_featured),
      created_by: userId,
      updated_at: nowIso(),
      published_at: isPublished ? nowIso() : null,
    } as AnyRow);

    const extraFiles = (input.files ?? []).filter((file) => file.path !== "index.html");
    const normalised: { path: string; content: string }[] = [{ path: "index.html", content: input.source_html }];
    const seen = new Set<string>(["index.html"]);
    for (const file of extraFiles) {
      const path = validateProjectPath(file.path);
      if (seen.has(path)) throw new AppError("VALIDATION_ERROR", `Duplicate template file: ${path}`);
      seen.add(path);
      normalised.push({ path, content: file.content });
    }
    const files: TemplateFileRow[] = [];
    for (const file of normalised) {
      files.push(
        await this.insert<TemplateFileRow>("template_files", {
          template_id: template.id,
          path: file.path,
          content: file.content,
        } as AnyRow),
      );
    }
    await this.recordTemplateVersion(template, normalised, template.version ?? 1, userId);
    await this.writeAudit({
      org_id: input.org_id ?? null,
      actor_user_id: userId,
      action: "template.created",
      resource_type: "template",
      resource_id: template.id,
      metadata: { slug, title: template.title, build_status: template.build_status, is_published: template.is_published },
    });
    return { template, files };
  }

  async updateTemplate(id: string, patch: Partial<TemplateRow> & { source_html?: string }): Promise<TemplateRow> {
    const template = await this.getTemplate(id);
    if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
    const { source_html, ...rest } = patch;
    const next: Partial<TemplateRow> = { ...rest, updated_at: nowIso() };
    if (rest.is_published) {
      if (template.build_status !== "passed") {
        throw new AppError("BUILD_FAILED", "Run a successful build verification before publishing this template.", 422);
      }
      if (!template.is_published) next.published_at = nowIso();
    }
    if (source_html !== undefined) {
      const files = await this.getTemplateFiles(id);
      const index = files.find((f) => f.path === "index.html");
      if (index) {
        await this.update<TemplateFileRow>("template_files", { id: index.id }, { content: source_html });
      } else {
        await this.insert<TemplateFileRow>("template_files", { template_id: id, path: "index.html", content: source_html } as AnyRow);
      }
      next.version = (template.version ?? 1) + 1;
    }
    const rows = await this.update<TemplateRow>("templates", { id }, next as AnyRow);
    const updated = rows[0] ?? template;
    // New source changes produce a new append-only version snapshot. Non-file
    // metadata updates keep the same version snapshot (idempotent).
    if (source_html !== undefined) {
      await this.recordTemplateVersion(updated, await this.getTemplateFiles(id), updated.version ?? 1, null);
    }
    return updated;
  }

  async publishTemplate(id: string, published: boolean, userId?: string | null): Promise<TemplateRow> {
    const template = await this.getTemplate(id);
    if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
    if (published && template.build_status !== "passed") {
      throw new AppError("BUILD_FAILED", "Only templates that pass build verification can be published.", 422);
    }
    if (published) {
      // Freeze the exact files being published before enabling discovery.
      await this.ensureLatestTemplateSnapshot(template.id);
    }
    const next = await this.update<TemplateRow>("templates", { id }, {
      is_published: published,
      published_at: published ? template.published_at ?? nowIso() : template.published_at,
      updated_at: nowIso(),
    } as AnyRow);
    await this.writeAudit({
      org_id: template.org_id,
      actor_user_id: userId ?? null,
      action: published ? "template.published" : "template.unpublished",
      resource_type: "template",
      resource_id: template.id,
      metadata: { slug: template.slug },
    });
    return next[0] ?? template;
  }

  async deleteTemplate(id: string, userId?: string | null): Promise<void> {
    const template = await this.getTemplate(id);
    if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
    const used = await this.count("projects", { template_id: id });
    if (used > 0) {
      throw new AppError("CONFLICT", "This template has been used in projects. Unpublish it instead of deleting it.", 409);
    }
    await this.deleteRows("template_files", { template_id: id });
    await this.deleteRows("template_versions", { template_id: id });
    await this.deleteRows("templates", { id });
    await this.writeAudit({
      org_id: template.org_id,
      actor_user_id: userId ?? null,
      action: "template.deleted",
      resource_type: "template",
      resource_id: id,
      metadata: { slug: template.slug, title: template.title },
    });
  }

  // ---------------------------------------------------------------------------
  // Projects & files
  // ---------------------------------------------------------------------------

  async listProjects(orgId: string, includeArchived = false): Promise<ProjectRow[]> {
    const rows = await this.list<ProjectRow>("projects", { org_id: orgId }, { orderBy: "last_activity_at", ascending: false });
    return includeArchived ? rows : rows.filter((p) => !p.archived_at && p.status !== "archived");
  }

  async listAllProjects(): Promise<ProjectRow[]> {
    return this.list<ProjectRow>("projects", {}, { orderBy: "created_at", ascending: false });
  }

  async getProject(id: string): Promise<ProjectRow | null> {
    return this.getOne<ProjectRow>("projects", { id });
  }

  async getProjectForOrg(id: string, orgId: string): Promise<ProjectRow> {
    const project = await this.getProject(id);
    if (!project || project.org_id !== orgId) throw new AppError("NOT_FOUND", "Project not found.", 404);
    return project;
  }

  async createProjectFromTemplate(input: {
    orgId: string;
    userId: string | null;
    templateId: string;
    name?: string;
  }): Promise<ProjectRow> {
    const template = await this.getTemplate(input.templateId);
    if (!template || !template.is_published) throw new AppError("NOT_FOUND", "Template not found or not published.", 404);
    const org = await this.requireOrg(input.orgId);
    const planRank: Record<string, number> = { free: 0, pro: 1, enterprise: 2 };
    if ((planRank[org.plan] ?? 0) < (planRank[template.tier] ?? 0)) {
      throw new AppError(
        "ENTITLEMENT_REQUIRED",
        `The ${template.title} template is included in ${getPlan(template.tier).name}. Upgrade your plan to remix it.`,
        402,
        { feature: "tier", requiredPlan: template.tier, plan: org.plan },
      );
    }
    const existing = await this.list<ProjectRow>("projects", { org_id: input.orgId });
    const existingForTemplate = existing.find(
      (p) =>
        p.template_id === template.id &&
        p.status !== "archived" &&
        !p.archived_at &&
        (!input.userId || !p.created_by || p.created_by === input.userId),
    );
    if (existingForTemplate) {
      const existingFiles = await this.getProjectFiles(existingForTemplate.id);
      const hasOnlyPlaceholder =
        existingFiles.length === 0 || (existingFiles.length === 1 && existingFiles[0]?.path === "site.json");
      if (hasOnlyPlaceholder) {
        const snapshotInfo = await this.ensureLatestTemplateSnapshot(template.id);
        const liveTemplateFiles = (await this.getTemplateFiles(template.id)).map((file) => ({ path: file.path, content: file.content }));
        const mergedMap = new Map<string, { path: string; content: string }>();
        for (const file of snapshotInfo?.snapshot.files ?? []) {
          mergedMap.set(file.path, { path: file.path, content: file.content });
        }
        for (const file of liveTemplateFiles) {
          if (!mergedMap.has(file.path)) mergedMap.set(file.path, file);
        }
        const backfillFiles = Array.from(mergedMap.values());
        if (backfillFiles.length > 0) {
          const existingPaths = new Set(existingFiles.map((file) => file.path));
          const now = nowIso();
          await Promise.all(
            backfillFiles
              .filter((file) => !existingPaths.has(file.path))
              .map(async (file) => {
                const saved = await this.insert<ProjectFileRow>("project_files", {
                  project_id: existingForTemplate.id,
                  path: file.path,
                  content: file.content,
                  binary_key: null,
                  version: 1,
                  updated_by: input.userId,
                  updated_at: now,
                } as AnyRow);
                await this.insert<ProjectFileVersionRow>("project_file_versions", {
                  project_id: existingForTemplate.id,
                  project_file_id: saved.id,
                  path: saved.path,
                  content: saved.content,
                  version: 1,
                  created_by_ai: false,
                  prompt_message_id: null,
                  created_by: input.userId,
                } as AnyRow);
              }),
          );
        }
      }
      await this.syncProjectUsage(input.orgId);
      return existingForTemplate;
    }
    await this.checkEntitlement(input.orgId, "project_limit", 1);
    const slug = uniqueSlug(input.name || `${template.title} Remix`, new Set(existing.map((p) => p.slug)));
    // Clone from the immutable template snapshot and supplement any paths
    // present in template_files that are missing from an older snapshot so the
    // user always receives the complete template source tree.
    const snapshotInfo = await this.ensureLatestTemplateSnapshot(template.id);
    const liveTemplateFiles = (await this.getTemplateFiles(template.id)).map((file) => ({ path: file.path, content: file.content }));
    const mergedSource = new Map<string, { path: string; content: string }>();
    for (const file of snapshotInfo?.snapshot.files ?? []) {
      mergedSource.set(file.path, { path: file.path, content: file.content });
    }
    for (const file of liveTemplateFiles) {
      if (!mergedSource.has(file.path)) mergedSource.set(file.path, file);
    }
    const frozenFiles = Array.from(mergedSource.values());
    const sourceFiles = frozenFiles.length > 0 ? frozenFiles : [{ path: "index.html", content: template.prompt_text }];
    const project = await this.insert<ProjectRow>("projects", {
      org_id: input.orgId,
      template_id: template.id,
      name: input.name?.trim() || `${template.title} Remix`,
      slug,
      description: template.description,
      status: "draft",
      preview_url: null,
      deployed_url: null,
      current_deployment_id: null,
      sandbox_id: null,
      created_by: input.userId,
      source_template_version: snapshotInfo?.snapshot.version ?? template.version ?? 1,
      source_template_hash: snapshotInfo?.snapshot.contentHash ?? null,
      last_activity_at: nowIso(),
      updated_at: nowIso(),
      archived_at: null,
    } as AnyRow);

    const now = nowIso();
    await Promise.all(
      sourceFiles.map(async (file) => {
        const saved = await this.insert<ProjectFileRow>("project_files", {
          project_id: project.id,
          path: file.path,
          content: file.content,
          binary_key: null,
          version: 1,
          updated_by: input.userId,
          updated_at: now,
        } as AnyRow);
        await this.insert<ProjectFileVersionRow>("project_file_versions", {
          project_id: project.id,
          project_file_id: saved.id,
          path: saved.path,
          content: saved.content,
          version: 1,
          created_by_ai: false,
          prompt_message_id: null,
          created_by: input.userId,
        } as AnyRow);
      }),
    );
    await Promise.all([
      !sourceFiles.some((f) => f.path === "site.json")
        ? this.insert<ProjectFileRow>("project_files", {
            project_id: project.id,
            path: "site.json",
            content: JSON.stringify({ framework: template.framework, template: template.slug, version: snapshotInfo?.snapshot.version ?? template.version }, null, 2),
            binary_key: null,
            version: 1,
            updated_by: input.userId,
            updated_at: now,
          } as AnyRow)
        : Promise.resolve(),
      this.getOrCreateChatSession(project.id, input.orgId, input.userId),
      this.syncProjectUsage(input.orgId),
      this.writeUsage({
        org_id: input.orgId,
        user_id: input.userId,
        event_type: "project.created",
        metadata: { projectId: project.id, templateId: template.id },
      }),
      this.writeAudit({
        org_id: input.orgId,
        actor_user_id: input.userId,
        action: "project.created",
        resource_type: "project",
        resource_id: project.id,
        metadata: { template: template.slug, name: project.name, templateVersion: snapshotInfo?.snapshot.version ?? template.version },
      }),
    ]);
    // Per-user isolated workspace descriptor bound to the exact frozen template version.
    await this.insert<AnyRow>("editor_workspaces", {
      org_id: input.orgId,
      project_id: project.id,
      owner_user_id: input.userId,
      template_id: template.id,
      template_version_id: snapshotInfo?.versionRow.id ?? null,
      template_version: snapshotInfo?.snapshot.version ?? template.version ?? 1,
      template_snapshot_hash: snapshotInfo?.snapshot.contentHash ?? null,
      status: "active",
      metadata: { templateSlug: template.slug, templateTitle: template.title },
      updated_at: nowIso(),
    } as AnyRow);
    return project;
  }

  async updateProject(id: string, patch: Partial<ProjectRow>): Promise<ProjectRow> {
    const rows = await this.update<ProjectRow>("projects", { id }, {
      ...patch,
      updated_at: nowIso(),
      last_activity_at: nowIso(),
    } as AnyRow);
    if (!rows[0]) throw new AppError("NOT_FOUND", "Project not found.", 404);
    return rows[0];
  }

  async archiveProject(id: string, orgId: string): Promise<ProjectRow> {
    const project = await this.getProjectForOrg(id, orgId);
    const updated = await this.updateProject(id, { status: "archived", archived_at: nowIso() });
    await this.syncProjectUsage(orgId);
    await this.writeAudit({
      org_id: orgId,
      actor_user_id: null,
      action: "project.archived",
      resource_type: "project",
      resource_id: project.id,
      metadata: { name: project.name },
    });
    return updated;
  }

  async restoreProject(id: string, orgId: string): Promise<ProjectRow> {
    await this.getProjectForOrg(id, orgId);
    await this.checkEntitlement(orgId, "project_limit", 1);
    const updated = await this.updateProject(id, { status: "draft", archived_at: null });
    await this.syncProjectUsage(orgId);
    return updated;
  }

  async getProjectFiles(projectId: string): Promise<ProjectFileRow[]> {
    const rows = await this.list<ProjectFileRow>("project_files", { project_id: projectId });
    return rows.sort((a, b) => (a.path === "index.html" ? -1 : b.path === "index.html" ? 1 : a.path.localeCompare(b.path)));
  }

  async getProjectFilePreview(projectId: string): Promise<{ html: string; files: { path: string; content: string }[] }> {
    const files = await this.getProjectFiles(projectId);
    const index = files.find((f) => f.path === "index.html");
    if (!index) return { html: emptyHtml("No index.html yet"), files: files.map((f) => ({ path: f.path, content: f.content })) };
    let html = index.content;
    const byPath = new Map(files.map((file) => [file.path, file]));
    for (const file of files) {
      if (/\.css$/i.test(file.path)) {
        const escaped = escapeRegExp(file.path);
        const re = new RegExp(`<link\\b[^>]*href=["'](?:\\./|/)?${escaped}(?:\\?[^"']*)?["'][^>]*>`, "gi");
        html = html.replace(re, () => `<style data-source="${file.path.replace(/"/g, "")}">${file.content}</style>`);
      }
      if (/\.m?js$/i.test(file.path)) {
        const escaped = escapeRegExp(file.path);
        const re = new RegExp(`<script\\b([^>]*)src=["'](?:\\./|/)?${escaped}(?:\\?[^"']*)?["']([^>]*)></script>`, "gi");
        html = html.replace(re, (_match, before: string, after: string) => {
          const attrs = `${before} ${after}`;
          const isModule = /\btype=["']module["']/i.test(attrs);
          return `<script${isModule ? ' type="module"' : ""} data-source="${file.path.replace(/"/g, "")}">${file.content.replace(/<\/script/gi, "<\\/script")}</script>`;
        });
      }
    }
    // Inline small local image references that exist as text data URIs is not possible for
    // binary template assets here; the preview route serves project assets via signed URLs.
    void byPath;
    return { html, files: files.map((f) => ({ path: f.path, content: f.content })) };
  }

  async listFileVersions(projectId: string, path?: string): Promise<ProjectFileVersionRow[]> {
    const filter: Filter = { project_id: projectId };
    if (path) filter.path = validateProjectPath(path);
    return this.list<ProjectFileVersionRow>("project_file_versions", filter, { orderBy: "created_at", ascending: false });
  }

  async applyFileOperations(input: ApplyFileOperationsInput): Promise<{ changed: ChangedFile[]; files: ProjectFileRow[] }> {
    await this.getProjectForOrg(input.projectId, input.orgId);
    const current = await this.getProjectFiles(input.projectId);
    const staged = new Map<string, ProjectFileRow | null>(current.map((f) => [f.path, { ...f }]));
    const originals = new Map<string, ProjectFileRow | null>(current.map((f) => [f.path, f]));
    const summaries = new Map<string, string>();
    const ops = input.operations.map((raw) => aiOperationSchema.parse(raw));

    for (const op of ops) {
      const path = validateProjectPath(op.path);
      const existing = staged.get(path) ?? null;
      const summary = op.summary?.trim() || op.op.replace(/_/g, " ");

      if (op.op === "create_file" || op.op === "update_file") {
        if (typeof op.content !== "string") throw new AppError("VALIDATION_ERROR", `Operation ${op.op} requires content for ${path}.`);
        if (op.op === "update_file" && !existing) {
          throw new AppError("VALIDATION_ERROR", `Cannot update missing file ${path}. Use create_file first.`);
        }
        const next: ProjectFileRow = existing
          ? { ...existing, content: op.content, updated_at: nowIso() }
          : ({
              id: randomUUID(),
              project_id: input.projectId,
              path,
              content: op.content,
              binary_key: null,
              version: 0,
              updated_by: input.userId,
              updated_at: nowIso(),
              created_at: nowIso(),
            } as ProjectFileRow);
        staged.set(path, next);
        summaries.set(path, summary);
      } else if (op.op === "replace_in_file") {
        if (!existing) throw new AppError("VALIDATION_ERROR", `Cannot replace text in missing file ${path}.`);
        if (!op.search) throw new AppError("VALIDATION_ERROR", `replace_in_file requires a non-empty search string for ${path}.`);
        if (op.replace === undefined) throw new AppError("VALIDATION_ERROR", `replace_in_file requires a replacement for ${path}.`);
        if (!existing.content.includes(op.search)) {
          throw new AppError("VALIDATION_ERROR", `The requested text was not found in ${path}. Read the latest file and try again.`);
        }
        const nextContent = existing.content.split(op.search).join(op.replace);
        staged.set(path, { ...existing, content: nextContent, updated_at: nowIso() });
        summaries.set(path, summary);
      } else if (op.op === "delete_file") {
        if (path === "index.html") {
          throw new AppError("VALIDATION_ERROR", "index.html is the entry page and cannot be deleted. Update it instead.");
        }
        if (!existing) throw new AppError("VALIDATION_ERROR", `Cannot delete missing file ${path}.`);
        staged.set(path, null);
        summaries.set(path, summary);
      }
    }

    const changed: ChangedFile[] = [];
    const applied: Array<{ path: string; before: ProjectFileRow | null; afterId: string | null; versionRowId: string | null }> = [];
    try {
    for (const [path, next] of staged.entries()) {
      const before = originals.get(path) ?? null;
      if (next === null) {
        if (!before) continue;
        // Optimistic concurrency check: the file version must still match what we staged.
        if (before.version !== undefined && before.version !== null) {
          const fresh = await this.getOne<ProjectFileRow>("project_files", { id: before.id, project_id: input.projectId });
          if (!fresh || fresh.version !== before.version) {
            throw new AppError("CONFLICT", `File ${path} was modified concurrently. Reload and retry.`, 409, { code: "FILE_VERSION_CONFLICT", path });
          }
        }
        // Record the deletion snapshot before removing project_files (FK is ON DELETE SET NULL).
        const versionRow = await this.insert<ProjectFileVersionRow>("project_file_versions", {
          project_id: input.projectId,
          project_file_id: before.id,
          path,
          content: before.content,
          version: before.version,
          created_by_ai: input.createdByAi,
          prompt_message_id: input.promptMessageId,
          created_by: input.userId,
        } as AnyRow);
        const deletedCount = await this.deleteRows("project_files", { id: before.id, ...(before.version !== undefined ? { version: before.version } : {}) });
        if (deletedCount === 0) throw new AppError("CONFLICT", `File ${path} was modified concurrently. Reload and retry.`, 409, { code: "FILE_VERSION_CONFLICT", path });
        applied.push({ path, before, afterId: null, versionRowId: versionRow?.id ? String(versionRow.id) : null });
        changed.push({ path, before: before.content, after: null, op: "delete_file", summary: summaries.get(path) ?? "Deleted" });
        continue;
      }
      if (before) {
        if (before.content === next.content) continue;
        const newVersion = (before.version ?? 1) + 1;
        const updatedRows = await this.update<ProjectFileRow>(
          "project_files",
          { id: before.id, ...(before.version !== undefined ? { version: before.version } : {}) },
          { content: next.content, version: newVersion, updated_by: input.userId, updated_at: nowIso() },
        );
        if (updatedRows.length === 0) throw new AppError("CONFLICT", `File ${path} was modified concurrently. Reload and retry.`, 409, { code: "FILE_VERSION_CONFLICT", path });
        const versionRow = await this.insert<ProjectFileVersionRow>("project_file_versions", {
          project_id: input.projectId,
          project_file_id: before.id,
          path,
          content: next.content,
          version: newVersion,
          created_by_ai: input.createdByAi,
          prompt_message_id: input.promptMessageId,
          created_by: input.userId,
        } as AnyRow);
        applied.push({ path, before, afterId: before.id, versionRowId: versionRow?.id ? String(versionRow.id) : null });
        changed.push({ path, before: before.content, after: next.content, op: "update_file", summary: summaries.get(path) ?? "Updated" });
      } else {
        const inserted = await this.insert<ProjectFileRow>("project_files", {
          project_id: input.projectId,
          path,
          content: next.content,
          binary_key: null,
          version: 1,
          updated_by: input.userId,
          updated_at: nowIso(),
        } as AnyRow);
        const versionRow = await this.insert<ProjectFileVersionRow>("project_file_versions", {
          project_id: input.projectId,
          project_file_id: inserted.id,
          path,
          content: next.content,
          version: 1,
          created_by_ai: input.createdByAi,
          prompt_message_id: input.promptMessageId,
          created_by: input.userId,
        } as AnyRow);
        applied.push({ path, before: null, afterId: String(inserted.id), versionRowId: versionRow?.id ? String(versionRow.id) : null });
        changed.push({ path, before: null, after: next.content, op: "create_file", summary: summaries.get(path) ?? "Created" });
      }
    }
    } catch (error) {
      // Best-effort compensating rollback so a failed multi-file operation never leaves half-applied state.
      for (const entry of applied.reverse()) {
        try {
          if (entry.versionRowId) await this.deleteRows("project_file_versions", { id: entry.versionRowId });
          if (entry.before) {
            const existing = await this.getOne<ProjectFileRow>("project_files", { id: entry.before.id });
            if (existing) {
              await this.update("project_files", { id: existing.id }, { content: entry.before.content, version: entry.before.version, updated_by: entry.before.updated_by, updated_at: entry.before.updated_at } as AnyRow);
            } else {
              await this.insert("project_files", entry.before as unknown as AnyRow);
            }
          } else if (entry.afterId) {
            await this.deleteRows("project_files", { id: entry.afterId });
          }
        } catch {
          // rollback is best-effort; surface the original error
        }
      }
      throw error;
    }

    await this.updateProject(input.projectId, {});
    const files = await this.getProjectFiles(input.projectId);
    return { changed, files };
  }

  async restoreFileVersion(input: { orgId: string; projectId: string; versionId: string; userId: string | null }): Promise<ProjectFileRow> {
    await this.getProjectForOrg(input.projectId, input.orgId);
    const version = await this.getOne<ProjectFileVersionRow>("project_file_versions", {
      id: input.versionId,
      project_id: input.projectId,
    });
    if (!version) throw new AppError("NOT_FOUND", "File version not found.", 404);
    const files = await this.getProjectFiles(input.projectId);
    const existing = files.find((f) => f.path === version.path);
    const nextVersion = (existing?.version ?? 0) + 1;
    let saved: ProjectFileRow;
    if (existing) {
      const rows = await this.update<ProjectFileRow>(
        "project_files",
        { id: existing.id },
        { content: version.content, version: nextVersion, updated_by: input.userId, updated_at: nowIso() },
      );
      saved = rows[0] ?? existing;
    } else {
      saved = await this.insert<ProjectFileRow>("project_files", {
        project_id: input.projectId,
        path: version.path,
        content: version.content,
        binary_key: null,
        version: nextVersion,
        updated_by: input.userId,
        updated_at: nowIso(),
      } as AnyRow);
    }
    await this.insert<ProjectFileVersionRow>("project_file_versions", {
      project_id: input.projectId,
      project_file_id: saved.id,
      path: saved.path,
      content: saved.content,
      version: nextVersion,
      created_by_ai: false,
      prompt_message_id: null,
      created_by: input.userId,
    } as AnyRow);
    await this.updateProject(input.projectId, {});
    return saved;
  }

  // ---------------------------------------------------------------------------
  // Chat & generation runs
  // ---------------------------------------------------------------------------

  async getOrCreateChatSession(projectId: string, orgId: string, userId: string | null): Promise<ChatSessionRow> {
    const existing = await this.list<ChatSessionRow>("chat_sessions", { project_id: projectId }, { orderBy: "created_at", ascending: true, limit: 1 });
    if (existing[0]) return existing[0];
    return this.insert<ChatSessionRow>("chat_sessions", {
      project_id: projectId,
      org_id: orgId,
      user_id: userId,
      title: "New conversation",
      updated_at: nowIso(),
    } as AnyRow);
  }

  async getChatMessages(sessionId: string, limit = 60): Promise<ChatMessageRow[]> {
    const rows = await this.list<ChatMessageRow>("chat_messages", { session_id: sessionId }, { orderBy: "created_at", ascending: true });
    return rows.slice(-limit);
  }

  async addChatMessage(input: {
    session_id: string;
    project_id: string;
    role: "user" | "assistant" | "system";
    content: string;
    model_config_id?: string | null;
    run_id?: string | null;
    tool_calls?: JsonObject[] | null;
  }): Promise<ChatMessageRow> {
    const message = await this.insert<ChatMessageRow>("chat_messages", {
      ...input,
      model_config_id: input.model_config_id ?? null,
      run_id: input.run_id ?? null,
      tool_calls: input.tool_calls ?? null,
    } as AnyRow);
    await this.update<ChatSessionRow>("chat_sessions", { id: input.session_id }, { updated_at: nowIso() });
    return message;
  }

  async createGenerationRun(input: {
    project_id: string;
    session_id: string;
    org_id: string;
    user_id: string | null;
    model_config_id: string | null;
    prompt_message_id: string | null;
    idempotency_key?: string | null;
  }): Promise<GenerationRunRow> {
    return this.insert<GenerationRunRow>("generation_runs", {
      ...input,
      idempotency_key: input.idempotency_key ?? null,
      status: "running",
      token_input: 0,
      token_output: 0,
      cost_estimate: 0,
      error: null,
      started_at: nowIso(),
      finished_at: null,
    } as AnyRow);
  }

  async updateGenerationRun(id: string, patch: Partial<GenerationRunRow>): Promise<GenerationRunRow> {
    const rows = await this.update<GenerationRunRow>("generation_runs", { id }, patch as AnyRow);
    if (!rows[0]) throw new AppError("NOT_FOUND", "Generation run not found.", 404);
    return rows[0];
  }

  async findGenerationRunByKey(orgId: string, key: string): Promise<GenerationRunRow | null> {
    return this.getOne<GenerationRunRow>("generation_runs", { org_id: orgId, idempotency_key: key });
  }

  async countModelRunsSince(orgId: string, modelConfigId: string, sinceIso: string): Promise<number> {
    const rows = await this.select("generation_runs", { org_id: orgId, model_config_id: modelConfigId });
    return rows.filter((r) => String(r.started_at ?? "") >= sinceIso).length;
  }

  // ---------------------------------------------------------------------------
  // AI model configuration
  // ---------------------------------------------------------------------------

  private normalizeModelConfig(row: AiModelConfigRow): AiModelConfigRow {
    // The built-in deterministic editor is sometimes seeded/migrated with a misleading
    // cloud-model label. Always present it truthfully as the local deterministic engine.
    if (row.provider === "getlayers" && row.model_id === "studio-local-v1" && row.display_name !== "Studio Local Engine") {
      return {
        ...row,
        display_name: "Studio Local Engine",
        description: row.description?.trim() ? row.description : "Built-in deterministic UI editor. Works with no API key and never leaves this server.",
      };
    }
    return row;
  }

  async listModelConfigs(includeDisabled = false): Promise<AiModelConfigRow[]> {
    let rows = await this.list<AiModelConfigRow>("ai_model_configs", {}, { orderBy: "created_at", ascending: true });
    if (!includeDisabled) rows = rows.filter((m) => m.is_enabled);
    rows = rows.map((row) => this.normalizeModelConfig(row));
    return [...rows].sort((a, b) => Number(b.is_default) - Number(a.is_default));
  }

  async getModelConfig(id: string): Promise<AiModelConfigRow | null> {
    const row = await this.getOne<AiModelConfigRow>("ai_model_configs", { id });
    return row ? this.normalizeModelConfig(row) : null;
  }

  async availableModelsForPlan(plan: PlanId): Promise<AiModelConfigRow[]> {
    const models = await this.listModelConfigs(false);
    return models.filter((m) => (m.allowed_plans ?? []).includes(plan));
  }

  async createModelConfig(input: Omit<AiModelConfigRow, "id" | "created_at" | "updated_at">): Promise<AiModelConfigRow> {
    const duplicate = await this.getOne<AiModelConfigRow>("ai_model_configs", {
      provider: input.provider,
      model_id: input.model_id,
    });
    if (duplicate) throw new AppError("CONFLICT", "A model with this provider and model ID already exists.", 409);
    if (input.is_default) {
      await this.updateRows("ai_model_configs", { is_default: true }, { is_default: false, updated_at: nowIso() });
    }
    return this.insert<AiModelConfigRow>("ai_model_configs", { ...input, updated_at: nowIso() } as AnyRow);
  }

  async updateModelConfig(id: string, patch: Partial<AiModelConfigRow>): Promise<AiModelConfigRow> {
    const current = await this.getModelConfig(id);
    if (!current) throw new AppError("NOT_FOUND", "Model configuration not found.", 404);
    if (patch.is_default) {
      await this.updateRows("ai_model_configs", { is_default: true }, { is_default: false, updated_at: nowIso() });
    }
    if (patch.provider || patch.model_id) {
      const duplicate = await this.getOne<AiModelConfigRow>("ai_model_configs", {
        provider: patch.provider ?? current.provider,
        model_id: patch.model_id ?? current.model_id,
      });
      if (duplicate && duplicate.id !== id) throw new AppError("CONFLICT", "Another model uses this provider and model ID.", 409);
    }
    const rows = await this.update<AiModelConfigRow>("ai_model_configs", { id }, { ...patch, updated_at: nowIso() } as AnyRow);
    return rows[0] ?? current;
  }

  async deleteModelConfig(id: string): Promise<void> {
    const current = await this.getModelConfig(id);
    if (!current) throw new AppError("NOT_FOUND", "Model configuration not found.", 404);
    const runs = await this.count("generation_runs", { model_config_id: id });
    if (runs > 0) {
      await this.updateModelConfig(id, { is_enabled: false, is_default: false });
      return;
    }
    await this.deleteRows("ai_model_configs", { id });
  }

  // ---------------------------------------------------------------------------
  // Deployments, hosting & custom domains
  // ---------------------------------------------------------------------------

  async listDeployments(projectId: string): Promise<DeploymentRow[]> {
    return this.list<DeploymentRow>("deployments", { project_id: projectId }, { orderBy: "created_at", ascending: false });
  }

  async getDeployment(id: string): Promise<DeploymentRow | null> {
    return this.getOne<DeploymentRow>("deployments", { id });
  }

  async createDeployment(input: {
    project_id: string;
    org_id: string;
    status: DeploymentRow["status"];
    provider: string;
    provider_deployment_id?: string | null;
    url?: string | null;
    logs?: string | null;
    snapshot?: DeploymentRow["snapshot"];
    idempotency_key?: string | null;
    created_by: string | null;
    finished_at?: string | null;
  }): Promise<DeploymentRow> {
    return this.insert<DeploymentRow>("deployments", {
      ...input,
      provider_deployment_id: input.provider_deployment_id ?? null,
      url: input.url ?? null,
      logs: input.logs ?? null,
      snapshot: input.snapshot ?? null,
      idempotency_key: input.idempotency_key ?? null,
      finished_at: input.finished_at ?? null,
    } as AnyRow);
  }

  async findDeploymentByKey(orgId: string, key: string): Promise<DeploymentRow | null> {
    return this.getOne<DeploymentRow>("deployments", { org_id: orgId, idempotency_key: key });
  }

  async updateDeployment(id: string, patch: Partial<DeploymentRow>): Promise<DeploymentRow> {
    const rows = await this.update<DeploymentRow>("deployments", { id }, patch as AnyRow);
    if (!rows[0]) throw new AppError("NOT_FOUND", "Deployment not found.", 404);
    return rows[0];
  }

  async setCurrentDeployment(projectId: string, deploymentId: string, appUrl?: string): Promise<ProjectRow> {
    const deployment = await this.getDeployment(deploymentId);
    if (!deployment) throw new AppError("NOT_FOUND", "Deployment not found.", 404);
    const base = (appUrl || "").replace(/\/$/, "");
    const url = deployment.url || `${base}/sites/${projectId}`;
    return this.updateProject(projectId, { current_deployment_id: deploymentId, deployed_url: url, status: "deployed" });
  }

  async getHostedDeployment(projectId: string, deploymentId?: string | null): Promise<{ project: ProjectRow; deployment: DeploymentRow } | null> {
    const project = await this.getProject(projectId);
    if (!project) return null;
    let deployment: DeploymentRow | null = null;
    if (deploymentId) {
      deployment = await this.getDeployment(deploymentId);
      if (deployment && deployment.project_id !== project.id) return null;
    }
    if (!deployment && project.current_deployment_id) deployment = await this.getDeployment(project.current_deployment_id);
    if (!deployment) {
      const recent = await this.listDeployments(project.id);
      deployment = recent.find((d) => d.status === "ready") ?? null;
    }
    if (!deployment) return null;
    return { project, deployment };
  }

  async listDeploymentsForOrg(orgId: string): Promise<DeploymentRow[]> {
    return this.list<DeploymentRow>("deployments", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async listCustomDomains(orgId: string): Promise<CustomDomainRow[]> {
    return this.list<CustomDomainRow>("custom_domains", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async addCustomDomain(input: { orgId: string; projectId: string; domain: string; cnameTarget: string; userId: string | null }): Promise<CustomDomainRow> {
    await this.getProjectForOrg(input.projectId, input.orgId);
    await this.checkEntitlement(input.orgId, "custom_domains", 1);
    const duplicate = await this.getOne<CustomDomainRow>("custom_domains", { domain: input.domain });
    if (duplicate) throw new AppError("CONFLICT", "This domain is already connected.", 409);
    const row = await this.insert<CustomDomainRow>("custom_domains", {
      org_id: input.orgId,
      project_id: input.projectId,
      domain: input.domain,
      verification_status: "pending",
      cname_target: input.cnameTarget,
      verified_at: null,
      ssl_status: "pending",
    } as AnyRow);
    await this.consumeEntitlement(input.orgId, "custom_domains", 1);
    await this.writeAudit({
      org_id: input.orgId,
      actor_user_id: input.userId,
      action: "domain.added",
      resource_type: "custom_domain",
      resource_id: row.id,
      metadata: { domain: row.domain, projectId: input.projectId },
    });
    return row;
  }

  async markCustomDomainVerified(id: string, orgId: string): Promise<CustomDomainRow> {
    const rows = await this.update<CustomDomainRow>("custom_domains", { id, org_id: orgId }, {
      verification_status: "verified",
      verified_at: nowIso(),
      ssl_status: "active",
    } as AnyRow);
    if (!rows[0]) throw new AppError("NOT_FOUND", "Custom domain not found.", 404);
    return rows[0];
  }

  async deleteCustomDomain(id: string, orgId: string, userId: string | null): Promise<void> {
    const row = await this.getOne<CustomDomainRow>("custom_domains", { id, org_id: orgId });
    if (!row) throw new AppError("NOT_FOUND", "Custom domain not found.", 404);
    await this.deleteRows("custom_domains", { id });
    await this.writeAudit({
      org_id: orgId,
      actor_user_id: userId,
      action: "domain.removed",
      resource_type: "custom_domain",
      resource_id: id,
      metadata: { domain: row.domain },
    });
  }

  // ---------------------------------------------------------------------------
  // Billing, webhooks & subscriptions
  // ---------------------------------------------------------------------------

  async listSubscriptionsForOrg(orgId: string): Promise<SubscriptionRow[]> {
    return this.list<SubscriptionRow>("subscriptions", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async listAllSubscriptions(): Promise<SubscriptionRow[]> {
    return this.list<SubscriptionRow>("subscriptions", {}, { orderBy: "created_at", ascending: false });
  }

  async getLatestSubscription(orgId: string): Promise<SubscriptionRow | null> {
    const rows = await this.listSubscriptionsForOrg(orgId);
    return rows[0] ?? null;
  }

  async recordSubscription(input: {
    org_id: string;
    plan: PlanId;
    status: string;
    billing_cycle: string;
    razorpay_subscription_id?: string | null;
    razorpay_order_id?: string | null;
    razorpay_payment_id?: string | null;
    current_period_start?: string | null;
    current_period_end?: string | null;
  }): Promise<SubscriptionRow> {
    const existing = input.razorpay_subscription_id
      ? await this.getOne<SubscriptionRow>("subscriptions", { razorpay_subscription_id: input.razorpay_subscription_id })
      : input.razorpay_order_id
        ? await this.getOne<SubscriptionRow>("subscriptions", { razorpay_order_id: input.razorpay_order_id })
        : null;
    if (existing) {
      const rows = await this.update<SubscriptionRow>("subscriptions", { id: existing.id }, {
        plan: input.plan,
        status: input.status,
        billing_cycle: input.billing_cycle,
        razorpay_payment_id: input.razorpay_payment_id ?? existing.razorpay_payment_id,
        current_period_start: input.current_period_start ?? existing.current_period_start,
        current_period_end: input.current_period_end ?? existing.current_period_end,
        updated_at: nowIso(),
      } as AnyRow);
      return rows[0] ?? existing;
    }
    return this.insert<SubscriptionRow>("subscriptions", {
      ...input,
      razorpay_subscription_id: input.razorpay_subscription_id ?? null,
      razorpay_order_id: input.razorpay_order_id ?? null,
      razorpay_payment_id: input.razorpay_payment_id ?? null,
      current_period_start: input.current_period_start ?? null,
      current_period_end: input.current_period_end ?? null,
      updated_at: nowIso(),
    } as AnyRow);
  }

  async recordWebhookEvent(eventId: string, provider: string, eventType: string): Promise<{ duplicate: boolean; event: WebhookEventRow }> {
    const existing = await this.getOne<WebhookEventRow>("webhook_events", { event_id: eventId });
    if (existing) return { duplicate: true, event: existing };
    const event: WebhookEventRow = {
      event_id: eventId,
      provider,
      event_type: eventType,
      status: "received",
      error: null,
      created_at: nowIso(),
      processed_at: null,
    };
    await this.insert<WebhookEventRow>("webhook_events", { ...event });
    return { duplicate: false, event };
  }

  async finishWebhookEvent(eventId: string, status: WebhookEventRow["status"], error?: string | null): Promise<void> {
    await this.update<WebhookEventRow>("webhook_events", { event_id: eventId }, {
      status,
      error: error ?? null,
      processed_at: nowIso(),
    } as AnyRow);
  }

  async listWebhookEvents(limit = 50): Promise<WebhookEventRow[]> {
    return this.list<WebhookEventRow>("webhook_events", {}, { orderBy: "created_at", ascending: false, limit });
  }

  async addDlq(input: { provider: string; eventId: string; payload: JsonObject; error: string }): Promise<WebhookDlqRow> {
    return this.insert<WebhookDlqRow>("webhook_dlq", {
      provider: input.provider,
      event_id: input.eventId,
      payload: input.payload,
      error: input.error,
      attempts: 1,
      last_attempt_at: nowIso(),
      resolved_at: null,
    } as AnyRow);
  }

  async listDlq(includeResolved = false): Promise<WebhookDlqRow[]> {
    const rows = await this.list<WebhookDlqRow>("webhook_dlq", {}, { orderBy: "created_at", ascending: false });
    return includeResolved ? rows : rows.filter((r) => !r.resolved_at);
  }

  async resolveDlq(id: string): Promise<void> {
    await this.update<WebhookDlqRow>("webhook_dlq", { id }, { resolved_at: nowIso(), last_attempt_at: nowIso() } as AnyRow);
  }

  // ---------------------------------------------------------------------------
  // MCP credentials, connections & audit
  // ---------------------------------------------------------------------------

  async createMcpApiKey(orgId: string, userId: string | null, label: string): Promise<{ key: string; record: McpApiKeyRow }> {
    const raw = `gl_mcp_${randomBytes(24).toString("hex")}`;
    const record = await this.insert<McpApiKeyRow>("mcp_api_keys", {
      org_id: orgId,
      user_id: userId,
      label,
      key_prefix: raw.slice(0, 14),
      key_hash: hashMcpKey(raw),
      last_used_at: null,
      revoked_at: null,
    } as AnyRow);
    await this.writeAudit({
      org_id: orgId,
      actor_user_id: userId,
      action: "mcp.key_created",
      resource_type: "mcp_api_key",
      resource_id: record.id,
      metadata: { label, prefix: record.key_prefix },
    });
    return { key: raw, record };
  }

  async listMcpApiKeys(orgId: string): Promise<McpApiKeyRow[]> {
    return this.list<McpApiKeyRow>("mcp_api_keys", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async revokeMcpApiKey(id: string, orgId: string, userId: string | null): Promise<void> {
    const key = await this.getOne<McpApiKeyRow>("mcp_api_keys", { id, org_id: orgId });
    if (!key) throw new AppError("NOT_FOUND", "API key not found.", 404);
    await this.update<McpApiKeyRow>("mcp_api_keys", { id }, { revoked_at: nowIso() } as AnyRow);
    await this.writeAudit({
      org_id: orgId,
      actor_user_id: userId,
      action: "mcp.key_revoked",
      resource_type: "mcp_api_key",
      resource_id: id,
      metadata: { label: key.label },
    });
  }

  async resolveMcpApiKey(raw: string): Promise<{ org: OrganizationRow; userId: string | null; plan: PlanId } | null> {
    const hash = hashMcpKey(raw);
    const key = await this.getOne<McpApiKeyRow>("mcp_api_keys", { key_hash: hash });
    if (!key || key.revoked_at) return null;
    if (key.user_id) {
      const membership = await this.getOne<OrganizationMemberRow>("organization_members", { org_id: key.org_id, user_id: key.user_id });
      if (!membership) return null;
      const securityState = await this.getOne<Record<string, unknown>>("account_security_states", { user_id: key.user_id, status: "suspended" });
      if (securityState) return null;
    }
    const org = await this.getOrg(key.org_id);
    if (!org || org.suspended_at) return null;
    await this.update<McpApiKeyRow>("mcp_api_keys", { id: key.id }, { last_used_at: nowIso() } as AnyRow);
    return { org, userId: key.user_id, plan: org.plan };
  }

  async listMcpConnections(orgId: string): Promise<McpConnectionRow[]> {
    return this.list<McpConnectionRow>("mcp_connections", { org_id: orgId }, { orderBy: "created_at", ascending: false });
  }

  async createMcpConnection(input: { orgId: string; userId: string | null; serverUrl: string; serverLabel: string; authType: string }): Promise<McpConnectionRow> {
    let url: URL;
    try {
      url = new URL(input.serverUrl);
    } catch {
      throw new AppError("VALIDATION_ERROR", "Enter a valid MCP server URL.");
    }
    if (url.username || url.password) throw new AppError("VALIDATION_ERROR", "MCP server URL must not contain embedded credentials.");
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    const isLocalhost = host === "localhost" || host === "127.0.0.1" || host === "::1";
    const nodeEnv = readEnv("NODE_ENV");
    const localHttpAllowed = isLocalhost && (nodeEnv === "test" || nodeEnv === "development");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && localHttpAllowed)) {
      throw new AppError("VALIDATION_ERROR", "MCP server URL must use HTTPS (HTTP loopback is allowed only in local development/test).");
    }
    if (isLocalhost) {
      if (!localHttpAllowed && url.protocol !== "https:") throw new AppError("VALIDATION_ERROR", "Loopback MCP servers are not allowed outside local development/test.");
      if (nodeEnv === "production") throw new AppError("VALIDATION_ERROR", "Loopback and internal MCP server addresses are blocked in production.");
    } else {
      const blockedHost = (address: string) =>
        /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(address) ||
        address === "::1" || address === "::" || /^(fc|fd|fe80|ff)/i.test(address) || /^(2001:db8|64:ff9b|2002:)/i.test(address) ||
        /(^|\.)(internal|local|localhost)$/i.test(address) || /^metadata\./i.test(address);
      if (blockedHost(host)) throw new AppError("VALIDATION_ERROR", "MCP server URL cannot target private, link-local or metadata addresses.");
      try {
        const answers = await lookup(host, { all: true, verbatim: true });
        if (answers.some((answer) => blockedHost(answer.address.toLowerCase().replace(/^\[|\]$/g, "")))) {
          throw new AppError("VALIDATION_ERROR", "MCP server hostname resolves to a private, link-local or metadata address.");
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        // DNS failure fails closed: the server cannot be validated safely.
        throw new AppError("VALIDATION_ERROR", "MCP server hostname could not be resolved safely.");
      }
    }
    return this.insert<McpConnectionRow>("mcp_connections", {
      org_id: input.orgId,
      user_id: input.userId,
      server_url: url.toString(),
      server_label: input.serverLabel,
      auth_type: input.authType,
      credential_ref: null,
      is_active: true,
    } as AnyRow);
  }

  async deleteMcpConnection(id: string, orgId: string): Promise<void> {
    const row = await this.getOne<McpConnectionRow>("mcp_connections", { id, org_id: orgId });
    if (!row) throw new AppError("NOT_FOUND", "MCP connection not found.", 404);
    await this.deleteRows("mcp_connections", { id });
  }

  async writeMcpAudit(input: {
    org_id: string;
    user_id: string | null;
    tool_name: string;
    input_summary: string;
    output_summary: string;
    latency_ms: number;
    status: McpAuditStatus;
  }): Promise<McpToolAuditRow> {
    return this.insert<McpToolAuditRow>("mcp_tool_audit", {
      ...input,
      input_summary: input.input_summary.slice(0, 1000),
      output_summary: input.output_summary.slice(0, 1000),
    } as AnyRow);
  }

  async listMcpAudit(orgId?: string, limit = 100): Promise<McpToolAuditRow[]> {
    const filter: Filter = {};
    if (orgId) filter.org_id = orgId;
    return this.list<McpToolAuditRow>("mcp_tool_audit", filter, { orderBy: "created_at", ascending: false, limit });
  }

  // ---------------------------------------------------------------------------
  // Audit, usage & feature flags
  // ---------------------------------------------------------------------------

  async writeAudit(input: {
    org_id: string | null;
    actor_user_id: string | null;
    action: string;
    resource_type: string;
    resource_id?: string | null;
    metadata?: JsonObject | null;
    ip?: string | null;
  }): Promise<AuditLogRow> {
    return this.insert<AuditLogRow>("audit_logs", {
      org_id: input.org_id,
      actor_user_id: input.actor_user_id,
      action: input.action,
      resource_type: input.resource_type,
      resource_id: input.resource_id ?? null,
      metadata: input.metadata ?? null,
      ip: input.ip ?? null,
    } as AnyRow);
  }

  async listAuditLogs(options: { limit?: number; orgId?: string; action?: string } = {}): Promise<AuditLogRow[]> {
    const filter: Filter = {};
    if (options.orgId) filter.org_id = options.orgId;
    let rows = await this.list<AuditLogRow>("audit_logs", filter, { orderBy: "created_at", ascending: false });
    if (options.action) rows = rows.filter((r) => r.action === options.action || r.action.startsWith(options.action!));
    return rows.slice(0, options.limit ?? 100);
  }

  async writeUsage(input: { org_id: string; user_id: string | null; event_type: string; metadata?: JsonObject | null }): Promise<void> {
    await this.insert("usage_events", {
      org_id: input.org_id,
      user_id: input.user_id,
      event_type: input.event_type,
      metadata: input.metadata ?? null,
    } as AnyRow);
  }

  async listUsageEvents(orgId?: string, limit = 100): Promise<Array<{ id: string; org_id: string; user_id: string | null; event_type: string; metadata: JsonObject | null; created_at: string }>> {
    const filter: Filter = {};
    if (orgId) filter.org_id = orgId;
    return this.list("usage_events", filter, { orderBy: "created_at", ascending: false, limit });
  }

  async getFeatureFlag(key: string): Promise<FeatureFlagRow | null> {
    return this.getOne<FeatureFlagRow>("feature_flags", { key });
  }

  async isFeatureEnabled(key: string, fallback = true): Promise<boolean> {
    const flag = await this.getFeatureFlag(key);
    return flag ? flag.enabled : fallback;
  }

  async listFeatureFlags(): Promise<FeatureFlagRow[]> {
    return this.list<FeatureFlagRow>("feature_flags", {}, { orderBy: "key", ascending: true });
  }

  async setFeatureFlag(key: string, enabled: boolean, description: string | undefined, userId: string | null): Promise<FeatureFlagRow> {
    const existing = await this.getFeatureFlag(key);
    if (existing) {
      const rows = await this.update<FeatureFlagRow>("feature_flags", { key }, {
        enabled,
        description: description ?? existing.description,
        updated_by: userId,
        updated_at: nowIso(),
      } as AnyRow);
      return rows[0] ?? existing;
    }
    return this.insert<FeatureFlagRow>("feature_flags", {
      key,
      enabled,
      description: description ?? "",
      updated_by: userId,
      updated_at: nowIso(),
    } as AnyRow);
  }

  async getPlatformStats(): Promise<{
    orgs: number;
    projects: number;
    deployments: number;
    templates: number;
    publishedTemplates: number;
    runs: number;
    failedRuns: number;
    mcpCalls: number;
    mcpDenied: number;
    tokensInput: number;
    tokensOutput: number;
    cost: number;
    recentRuns: GenerationRunRow[];
  }> {
    const [orgs, projects, deployments, templates, runs, mcp] = await Promise.all([
      this.select("organizations", {}),
      this.select("projects", {}),
      this.select("deployments", {}),
      this.select("templates", {}),
      this.select("generation_runs", {}),
      this.select("mcp_tool_audit", {}),
    ]);
    const recentRuns = await this.list<GenerationRunRow>("generation_runs", {}, { orderBy: "created_at", ascending: false, limit: 8 });
    return {
      orgs: orgs.length,
      projects: projects.length,
      deployments: deployments.length,
      templates: templates.length,
      publishedTemplates: templates.filter((t) => t.is_published).length,
      runs: runs.length,
      failedRuns: runs.filter((r) => r.status === "failed").length,
      mcpCalls: mcp.length,
      mcpDenied: mcp.filter((m) => m.status === "denied").length,
      tokensInput: runs.reduce((sum, r) => sum + Number(r.token_input ?? 0), 0),
      tokensOutput: runs.reduce((sum, r) => sum + Number(r.token_output ?? 0), 0),
      cost: runs.reduce((sum, r) => sum + Number(r.cost_estimate ?? 0), 0),
      recentRuns,
    };
  }

  // ---------------------------------------------------------------------------
  // Phase 2–13: Clerk mirror sync, support, feedback, status, GDPR, analytics
  // ---------------------------------------------------------------------------

  async getProjectBySlug(orgId: string, slug: string): Promise<ProjectRow | null> {
    return this.getOne<ProjectRow>("projects", { org_id: orgId, slug });
  }

  async writeProjectActivity(input: { projectId: string; orgId: string; userId: string | null; action: string; metadata?: JsonObject | null }): Promise<ProjectActivityLogRow> {
    return this.insert<ProjectActivityLogRow>("project_activity_log", {
      project_id: input.projectId,
      org_id: input.orgId,
      user_id: input.userId,
      action: input.action,
      metadata: input.metadata ?? null,
    } as AnyRow);
  }

  async listProjectActivity(projectId: string, limit = 50): Promise<ProjectActivityLogRow[]> {
    return this.list<ProjectActivityLogRow>("project_activity_log", { project_id: projectId }, { orderBy: "created_at", ascending: false, limit });
  }

  /**
   * Applies a verified Clerk webhook event to the identity mirror tables.
   * Covers user.*, organization.* and organizationMembership.* events.
   */
  async applyClerkWebhookEvent(eventType: string, data: JsonObject): Promise<{ handled: boolean }> {
    const str = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
    const asObject = (value: unknown): JsonObject => (value && typeof value === "object" ? (value as JsonObject) : {});
    const emailFromUser = (user: JsonObject): string => {
      const primaryId = str(user.primary_email_address_id);
      const addresses = Array.isArray(user.email_addresses) ? user.email_addresses : [];
      const primary = addresses.map(asObject).find((item) => str(item.id) === primaryId) ?? asObject(addresses[0]);
      return str(primary.email_address) ?? `${str(user.id) ?? "user"}@clerk.local`;
    };
    const displayNameFromUser = (user: JsonObject): string => {
      const full = [str(user.first_name), str(user.last_name)].filter(Boolean).join(" ").trim();
      return full || str(user.username) || emailFromUser(user).split("@")[0] || "Creator";
    };

    if (eventType.startsWith("user.")) {
      const clerkUserId = str(data.id);
      if (!clerkUserId) return { handled: false };
      const existing = await this.getOne<ProfileRow>("profiles", { clerk_user_id: clerkUserId });
      if (eventType === "user.deleted") {
        if (existing) {
          await this.update<ProfileRow>("profiles", { id: existing.id }, { clerk_user_id: null, display_name: "Deleted user", updated_at: nowIso() } as AnyRow);
          await this.updateRows("mcp_api_keys", { user_id: existing.id, revoked_at: null }, { revoked_at: nowIso() } as AnyRow);
        }
        return { handled: true };
      }
      const email = emailFromUser(data);
      const displayName = displayNameFromUser(data);
      const avatarUrl = str(data.image_url);
      if (existing) {
        await this.update<ProfileRow>("profiles", { id: existing.id }, { email, display_name: displayName, avatar_url: avatarUrl, updated_at: nowIso() } as AnyRow);
      } else {
        await this.insert<ProfileRow>("profiles", {
          clerk_user_id: clerkUserId,
          email,
          display_name: displayName,
          avatar_url: avatarUrl,
          is_platform_admin: false,
          updated_at: nowIso(),
        } as AnyRow);
      }
      return { handled: true };
    }

    const ensureOrg = async (orgData: JsonObject): Promise<OrganizationRow | null> => {
      const clerkOrgId = str(orgData.id);
      if (!clerkOrgId) return null;
      const existing = await this.getOne<OrganizationRow>("organizations", { clerk_org_id: clerkOrgId });
      const name = str(orgData.name) ?? str(orgData.slug) ?? "My workspace";
      const existingSlugs = new Set((await this.listOrgs()).map((org) => org.slug));
      if (existing) {
        if (existing.name !== name) {
          const rows = await this.update<OrganizationRow>("organizations", { id: existing.id }, { name, updated_at: nowIso() } as AnyRow);
          return rows[0] ?? existing;
        }
        return existing;
      }
      const base = slugify(str(orgData.slug) ?? name);
      let candidate = base;
      let suffix = 2;
      while (existingSlugs.has(candidate)) candidate = `${base}-${suffix++}`;
      const created = await this.insert<OrganizationRow>("organizations", {
        clerk_org_id: clerkOrgId,
        name,
        slug: candidate,
        plan: "free",
        plan_status: "active",
        plan_source: "system",
        plan_current_period_end: null,
        suspended_at: null,
        updated_at: nowIso(),
      } as AnyRow);
      await this.materializeEntitlements(created.id, "free");
      await this.recordSubscription({ org_id: created.id, plan: "free", status: "active", billing_cycle: "forever" });
      return created;
    };

    if (eventType === "organization.created" || eventType === "organization.updated") {
      const org = await ensureOrg(data);
      return { handled: Boolean(org) };
    }
    if (eventType === "organization.deleted") {
      const clerkOrgId = str(data.id);
      if (!clerkOrgId) return { handled: false };
      const existing = await this.getOne<OrganizationRow>("organizations", { clerk_org_id: clerkOrgId });
      if (existing) {
        await this.update<OrganizationRow>("organizations", { id: existing.id }, { suspended_at: nowIso(), updated_at: nowIso() } as AnyRow);
        await this.deleteRows("organization_members", { org_id: existing.id });
        await this.writeAudit({ org_id: existing.id, actor_user_id: null, action: "clerk.organization_deleted", resource_type: "organization", resource_id: existing.id, metadata: { clerkOrgId } });
      }
      return { handled: true };
    }
    if (eventType.startsWith("organizationMembership.")) {
      const orgData = asObject(data.organization);
      const publicUser = asObject(data.public_user_data);
      const clerkUserId = str(publicUser.user_id);
      const clerkOrgId = str(orgData.id);
      if (!clerkUserId || !clerkOrgId) return { handled: false };
      let org = await ensureOrg(orgData);
      if (!org) return { handled: false };
      let profile = await this.getOne<ProfileRow>("profiles", { clerk_user_id: clerkUserId });
      if (!profile) {
        const email = str(publicUser.identifier) ?? `${clerkUserId}@clerk.local`;
        const name = [str(publicUser.first_name), str(publicUser.last_name)].filter(Boolean).join(" ").trim() || email.split("@")[0] || "Member";
        profile = await this.insert<ProfileRow>("profiles", {
          clerk_user_id: clerkUserId,
          email,
          display_name: name,
          avatar_url: str(publicUser.image_url),
          is_platform_admin: false,
          updated_at: nowIso(),
        } as AnyRow);
      }
      if (eventType === "organizationMembership.deleted") {
        await this.deleteRows("organization_members", { org_id: org.id, user_id: profile.id });
        await this.updateRows("mcp_api_keys", { org_id: org.id, user_id: profile.id, revoked_at: null }, { revoked_at: nowIso() } as AnyRow);
        await this.writeAudit({ org_id: org.id, actor_user_id: null, action: "clerk.membership_deleted", resource_type: "organization_member", resource_id: profile.id, metadata: { clerkOrgId } });
        return { handled: true };
      }
      const roleRaw = str(data.role) ?? "org:member";
      const role = roleRaw === "org:owner" || roleRaw === "owner" ? "owner" : roleRaw === "org:admin" || roleRaw === "admin" ? "admin" : "member";
      const existing = await this.getOne<OrganizationMemberRow>("organization_members", { org_id: org.id, user_id: profile.id });
      if (existing) {
        await this.update<OrganizationMemberRow>("organization_members", { org_id: org.id, user_id: profile.id }, { role } as AnyRow);
      } else {
        await this.insert<OrganizationMemberRow>("organization_members", { org_id: org.id, user_id: profile.id, role } as AnyRow);
      }
      return { handled: true };
    }
    return { handled: false };
  }

  async createSupportTicket(input: { orgId: string; userId: string | null; subject: string; body: string; priority?: SupportTicketRow["priority"] }): Promise<SupportTicketRow> {
    const ticket = await this.insert<SupportTicketRow>("support_tickets", {
      org_id: input.orgId,
      created_by: input.userId,
      subject: input.subject,
      body: input.body,
      status: "open",
      priority: input.priority ?? "normal",
      updated_at: nowIso(),
    } as AnyRow);
    await this.writeAudit({ org_id: input.orgId, actor_user_id: input.userId, action: "support.ticket_created", resource_type: "support_ticket", resource_id: ticket.id, metadata: { subject: input.subject, priority: ticket.priority } });
    return ticket;
  }

  async listSupportTickets(orgId?: string, limit = 100): Promise<SupportTicketRow[]> {
    const filter: Filter = {};
    if (orgId) filter.org_id = orgId;
    return this.list<SupportTicketRow>("support_tickets", filter, { orderBy: "created_at", ascending: false, limit });
  }

  async updateSupportTicket(id: string, patch: { status?: SupportTicketRow["status"]; priority?: SupportTicketRow["priority"] }): Promise<SupportTicketRow> {
    const current = await this.getOne<SupportTicketRow>("support_tickets", { id });
    if (!current) throw new AppError("NOT_FOUND", "Support ticket not found.", 404);
    const rows = await this.update<SupportTicketRow>("support_tickets", { id }, { ...patch, updated_at: nowIso() } as AnyRow);
    await this.writeAudit({ org_id: current.org_id, actor_user_id: null, action: "support.ticket_updated", resource_type: "support_ticket", resource_id: id, metadata: { ...patch } });
    return rows[0] ?? current;
  }

  async upsertGenerationFeedback(input: {
    orgId: string;
    userId: string | null;
    projectId: string;
    runId: string;
    modelConfigId: string | null;
    rating: "good" | "bad";
    comment?: string | null;
  }): Promise<GenerationFeedbackRow> {
    const existing = input.userId ? await this.getOne<GenerationFeedbackRow>("generation_feedback", { user_id: input.userId, run_id: input.runId }) : null;
    if (existing) {
      const rows = await this.update<GenerationFeedbackRow>("generation_feedback", { id: existing.id }, { rating: input.rating, comment: input.comment ?? null } as AnyRow);
      return rows[0] ?? existing;
    }
    const row = await this.insert<GenerationFeedbackRow>("generation_feedback", {
      org_id: input.orgId,
      user_id: input.userId,
      project_id: input.projectId,
      run_id: input.runId,
      model_config_id: input.modelConfigId,
      rating: input.rating,
      comment: input.comment ?? null,
    } as AnyRow);
    await this.writeUsage({ org_id: input.orgId, user_id: input.userId, event_type: "ai.feedback", metadata: { projectId: input.projectId, runId: input.runId, rating: input.rating } });
    return row;
  }

  async listGenerationFeedback(orgId?: string, limit = 200): Promise<GenerationFeedbackRow[]> {
    const filter: Filter = {};
    if (orgId) filter.org_id = orgId;
    return this.list<GenerationFeedbackRow>("generation_feedback", filter, { orderBy: "created_at", ascending: false, limit });
  }

  async listStatusComponents(): Promise<PlatformStatusComponentRow[]> {
    return this.list<PlatformStatusComponentRow>("platform_status_components", {}, { orderBy: "key", ascending: true });
  }

  async upsertStatusComponent(input: { key: string; name: string; status: PlatformStatusComponentRow["status"]; description?: string }): Promise<PlatformStatusComponentRow> {
    const existing = await this.getOne<PlatformStatusComponentRow>("platform_status_components", { key: input.key });
    if (existing) {
      const rows = await this.update<PlatformStatusComponentRow>("platform_status_components", { key: input.key }, {
        name: input.name,
        status: input.status,
        description: input.description ?? existing.description,
        updated_at: nowIso(),
      } as AnyRow);
      return rows[0] ?? existing;
    }
    return this.insert<PlatformStatusComponentRow>("platform_status_components", {
      key: input.key,
      name: input.name,
      status: input.status,
      description: input.description ?? "",
      updated_at: nowIso(),
    } as AnyRow);
  }

  async cleanupExpiredSandboxes(): Promise<{ expired: number }> {
    const rows = await this.list("sandboxes", {});
    const now = Date.now();
    let expired = 0;
    for (const row of rows) {
      const id = String(row.id ?? "");
      const status = String(row.status ?? "");
      const expiresAt = String(row.expires_at ?? "");
      if (id && status !== "destroyed" && expiresAt && new Date(expiresAt).getTime() < now) {
        await this.update("sandboxes", { id }, { status: "destroyed" } as AnyRow);
        expired += 1;
      }
    }
    if (expired > 0) {
      await this.writeAudit({ org_id: null, actor_user_id: null, action: "sandbox.orphans_cleaned", resource_type: "sandbox", resource_id: null, metadata: { expired } });
    }
    return { expired };
  }

  async getTemplateAnalytics(): Promise<Array<{ templateId: string; title: string; slug: string; forks: number; deployments: number; runs: number; avgEditRounds: number }>> {
    const [templates, projects, deployments, runs] = await Promise.all([
      this.list<TemplateRow>("templates", {}),
      this.list<ProjectRow>("projects", {}),
      this.list("deployments", {}),
      this.list("generation_runs", {}),
    ]);
    return templates
      .map((template) => {
        const tplProjects = projects.filter((p) => p.template_id === template.id);
        const projectIds = new Set(tplProjects.map((p) => p.id));
        const tplRuns = runs.filter((r) => projectIds.has(String(r.project_id)));
        const tplDeployments = deployments.filter((d) => projectIds.has(String(d.project_id)) && d.status === "ready");
        return {
          templateId: template.id,
          title: template.title,
          slug: template.slug,
          forks: tplProjects.length,
          deployments: tplDeployments.length,
          runs: tplRuns.length,
          avgEditRounds: tplProjects.length > 0 ? Number((tplRuns.length / tplProjects.length).toFixed(2)) : 0,
        };
      })
      .sort((a, b) => b.forks - a.forks);
  }

  async getModelQualityStats(): Promise<Array<{ modelId: string; displayName: string; provider: string; runs: number; failedRuns: number; tokensInput: number; tokensOutput: number; costEstimate: number; good: number; bad: number }>> {
    const [models, runs, feedback] = await Promise.all([this.list<AiModelConfigRow>("ai_model_configs", {}), this.list<GenerationRunRow>("generation_runs", {}), this.list<GenerationFeedbackRow>("generation_feedback", {})]);
    return models.map((model) => {
      const modelRuns = runs.filter((r) => r.model_config_id === model.id);
      const modelFeedback = feedback.filter((f) => f.model_config_id === model.id);
      return {
        modelId: model.id,
        displayName: model.display_name,
        provider: model.provider,
        runs: modelRuns.length,
        failedRuns: modelRuns.filter((r) => r.status === "failed").length,
        tokensInput: modelRuns.reduce((sum, r) => sum + Number(r.token_input ?? 0), 0),
        tokensOutput: modelRuns.reduce((sum, r) => sum + Number(r.token_output ?? 0), 0),
        costEstimate: Number(modelRuns.reduce((sum, r) => sum + Number(r.cost_estimate ?? 0), 0).toFixed(6)),
        good: modelFeedback.filter((f) => f.rating === "good").length,
        bad: modelFeedback.filter((f) => f.rating === "bad").length,
      };
    });
  }

  async exportOrgData(orgId: string): Promise<JsonObject> {
    const org = await this.requireOrg(orgId);
    const tables = [
      "profiles",
      "organization_members",
      "subscriptions",
      "entitlements",
      "plan_overrides",
      "templates",
      "projects",
      "project_files",
      "project_file_versions",
      "chat_sessions",
      "chat_messages",
      "generation_runs",
      "generation_feedback",
      "deployments",
      "custom_domains",
      "support_tickets",
      "mcp_connections",
      "mcp_api_keys",
      "mcp_tool_audit",
      "usage_events",
      "audit_logs",
    ];
    const data: Record<string, unknown[]> = { organization: [org] };
    for (const table of tables) {
      if (table === "profiles") {
        const members = await this.listMemberships(orgId);
        const profiles = [];
        for (const member of members) profiles.push(await this.getProfile(member.user_id));
        data.profiles = profiles.filter(Boolean);
      } else if (table === "project_files" || table === "project_file_versions" || table === "chat_messages" || table === "generation_feedback") {
        const projects = await this.list<ProjectRow>("projects", { org_id: orgId });
        const ids = new Set(projects.map((p) => p.id));
        const all = await this.list(table, {});
        data[table] = all.filter((row) => ids.has(String(row.project_id)));
      } else {
        data[table] = await this.list(table, { org_id: orgId });
      }
    }
    return { exportedAt: nowIso(), orgId, sections: data } as JsonObject;
  }

  async deleteOrgData(orgId: string): Promise<{ deleted: Record<string, number> }> {
    await this.requireOrg(orgId);
    const projects = await this.list<ProjectRow>("projects", { org_id: orgId });
    const projectIds = projects.map((p) => p.id);
    const templates = await this.list<TemplateRow>("templates", { org_id: orgId });
    const deleted: Record<string, number> = {};
    for (const projectId of projectIds) {
      deleted.chat_messages = (deleted.chat_messages ?? 0) + (await this.deleteRows("chat_messages", { project_id: projectId }));
      if (this.backend === "local") {
        deleted.project_file_versions = (deleted.project_file_versions ?? 0) + (await this.deleteRows("project_file_versions", { project_id: projectId }));
      }
      deleted.project_files = (deleted.project_files ?? 0) + (await this.deleteRows("project_files", { project_id: projectId }));
      deleted.project_activity_log = (deleted.project_activity_log ?? 0) + (await this.deleteRows("project_activity_log", { project_id: projectId }));
    }
    for (const template of templates) {
      deleted.template_files = (deleted.template_files ?? 0) + (await this.deleteRows("template_files", { template_id: template.id }));
      deleted.template_versions = (deleted.template_versions ?? 0) + (await this.deleteRows("template_versions", { template_id: template.id }));
    }
    const orgTables = [
      "support_tickets",
      "generation_feedback",
      "mcp_tool_audit",
      "mcp_connections",
      "mcp_api_keys",
      "saved_looks",
      "figma_frames",
      "sandboxes",
      "custom_domains",
      "deployments",
      "generation_runs",
      "chat_sessions",
      "projects",
      "templates",
      "plan_overrides",
      "entitlements",
      "subscriptions",
      "usage_events",
      "organization_members",
      ...(this.backend === "local" ? ["audit_logs"] : []),
    ];
    for (const table of orgTables) {
      deleted[table] = (deleted[table] ?? 0) + (await this.deleteRows(table, { org_id: orgId }));
    }
    deleted.organizations = await this.deleteRows("organizations", { id: orgId });
    return { deleted };
  }

  // ---------------------------------------------------------------------------
  // Low-level helpers with automatic ids and timestamps
  // ---------------------------------------------------------------------------

  async insert<T = AnyRow>(table: string, row: AnyRow): Promise<T> {
    return (await this.insertRow(table, row)) as T;
  }

  async update<T = AnyRow>(table: string, filter: Filter, patch: AnyRow): Promise<T[]> {
    return (await this.updateRows(table, filter, patch)) as T[];
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function emptyHtml(message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#060606;color:#f5f5f5;font-family:system-ui,sans-serif}main{text-align:center;padding:40px}p{color:#9a9a9a}</style></head><body><main><h1>Preview is empty</h1><p>${message}</p></main></body></html>`;
}

export function publicTemplate(template: TemplateRow) {
  return {
    id: template.id,
    slug: template.slug,
    title: template.title,
    description: template.description,
    category: template.category,
    framework: template.framework,
    tier: template.tier,
    thumbnail_url: template.thumbnail_url,
    prompt_text: template.prompt_text,
    tags: template.tags,
    version: template.version,
    is_featured: template.is_featured,
    published_at: template.published_at,
  };
}

export type PublicTemplate = ReturnType<typeof publicTemplate>;

export function asPlanId(value: string): PlanId {
  return value === "pro" || value === "enterprise" ? value : "free";
}

export function asProvider(value: string): ModelProvider {
  return value === "openai" || value === "anthropic" || value === "google" || value === "openrouter" || value === "getlayers"
    ? value
    : "getlayers";
}

export const ALL_PLANS = PLAN_LIST;
export type { AuthContext, FeatureKey, JsonObject, ProjectStatus, TemplateRow, ProjectRow, ProjectFileRow };
