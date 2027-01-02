import { randomUUID } from "node:crypto";
import { evaluateFeaturePolicy, getStore, nowIso } from "@getlayers/db";
import {
  AppError,
  isPaidPlan,
  type AiModelConfigRow,
  type AuthContext,
  type ProjectRow,
} from "@getlayers/shared";
import { env } from "@/lib/env";
import { assertEditorIdentifier } from "@/features/editor-platform/access";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { listCustomStudioModels } from "@/features/custom-providers/runtime";
import { decryptProviderApiKey, decryptProviderHeaders } from "@/features/custom-providers/vault";
import { readEnv } from "@getlayers/shared/env";
import {
  assertGate2Enabled,
  assertGate2UsableSecret,
  createGate2S2SHeaders,
  type Gate2ProjectFile,
} from "./gate2-handoff";

export const GATE2_ACTIVE_FLAG = "gate2_enabled";
export const GATE2_KILL_SWITCH_FLAG = "gate2_kill_switch";
const GATE2_SESSION_DEPLOY_ELIGIBLE_PLANS = new Set(["pro", "enterprise"]);

export interface Gate2Identity {
  userId: string;
  orgId: string;
  projectId: string;
  threadId: string;
}

export interface Gate2ResolvedIdentity {
  auth: AuthContext;
  project: ProjectRow;
}

export interface Gate2AuditInput {
  orgId?: string | null;
  userId?: string | null;
  projectId?: string | null;
  threadId?: string | null;
  action: string;
  outcome?: "allow" | "deny" | "error";
  code?: string | null;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

function cleanIp(value: string | null | undefined): string | null {
  if (!value) return null;
  const first = value.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{3,64}$/.test(first) ? first : null;
}

/** Writes a Gate 2 audit record. Never receives secrets or raw tokens. */
export async function writeGate2Audit(input: Gate2AuditInput): Promise<void> {
  try {
    const store = getStore();
    await store.insertRow("gate2_audit_logs", {
      org_id: input.orgId ?? null,
      user_id: input.userId ?? null,
      project_id: input.projectId ?? null,
      thread_id: input.threadId ?? null,
      action: input.action.slice(0, 120),
      outcome: input.outcome ?? "allow",
      code: input.code ? input.code.slice(0, 80) : null,
      ip_address: cleanIp(input.ipAddress),
      metadata: input.metadata ?? {},
      created_at: nowIso(),
    });
  } catch {
    // Audit failures must never break the primary flow; callers still fail closed
    // on auth/policy decisions before reaching business logic.
  }
}

/**
 * Validates the pinned Gate 2 identity tuple against the control-plane store:
 * user profile, org membership, project tenancy, workspace ownership and
 * archived state. Any missing/unknown record denies closed with
 * PROJECT_NOT_OWNED so existence is not leaked.
 */
export async function resolveGate2Identity(identity: Gate2Identity): Promise<Gate2ResolvedIdentity> {
  const userId = assertEditorIdentifier(identity.userId, "User id");
  const orgId = assertEditorIdentifier(identity.orgId, "Organization id");
  const projectId = assertEditorIdentifier(identity.projectId, "Project id");
  assertEditorIdentifier(identity.threadId, "Thread id");

  const store = getStore();
  const profile = await store.getProfile(userId);
  const org = await store.getOrg(orgId);
  if (!profile || !org) {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }
  if (org.suspended_at) {
    throw new AppError("WORKSPACE_QUARANTINED", "This workspace is suspended by a platform administrator.", 403);
  }
  const membership = await store.getOne<{ role?: string }>("organization_members", {
    org_id: orgId,
    user_id: userId,
  });
  if (!membership) {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }
  const suspension = await store.getOne<Record<string, unknown>>("account_security_states", {
    org_id: orgId,
    user_id: userId,
    status: "suspended",
  });
  if (suspension) {
    throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended pending administrator review.", 403);
  }

  let project: ProjectRow;
  try {
    project = await store.getProjectForOrg(projectId, orgId);
  } catch {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }
  if (project.status === "archived" || project.archived_at) {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }
  const workspace = await store.getOne<{
    owner_user_id?: string | null;
    status?: string;
  }>("editor_workspaces", { project_id: project.id, org_id: orgId });
  if (workspace?.status === "archived") {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }
  const owner = workspace?.owner_user_id || project.created_by || null;
  if (!owner || owner !== userId) {
    throw new AppError("PROJECT_NOT_OWNED", "Project is not owned by this user.", 403);
  }

  const role: AuthContext["role"] =
    membership.role === "owner" || membership.role === "admin" || membership.role === "member"
      ? membership.role
      : "member";
  const auth: AuthContext = {
    userId,
    orgId,
    role,
    plan: org.plan,
    email: profile.email,
    displayName: profile.display_name ?? "Creator",
    isPlatformAdmin: false,
    isElevatedAdmin: false,
    securityPermissions: [],
    isDemo: false,
  };
  return { auth, project };
}

/** Enforces env feature flag, kill switch, feature flags, secrets and plan eligibility. */
export async function assertGate2Eligible(auth: AuthContext): Promise<void> {
  assertGate2Enabled();
  assertGate2UsableSecret(env.gate2HandoffJwtSecret ?? undefined, "GATE2_HANDOFF_JWT_SECRET");
  assertGate2UsableSecret(env.gate2S2sHmacSecret ?? undefined, "GATE2_S2S_HMAC_SECRET");
  const store = getStore();
  if (await store.isFeatureEnabled(GATE2_KILL_SWITCH_FLAG, false)) {
    throw new AppError("KILL_SWITCH", "Pro Editor is temporarily unavailable.", 503);
  }
  if (!(await store.isFeatureEnabled(GATE2_ACTIVE_FLAG, true))) {
    throw new AppError("GATE2_DISABLED", "Pro Editor is disabled.", 503);
  }
  if (!GATE2_SESSION_DEPLOY_ELIGIBLE_PLANS.has(auth.plan) || !isPaidPlan(auth.plan)) {
    throw new AppError("PLAN_NOT_ELIGIBLE", "Pro Editor requires the Pro or Enterprise plan.", 403, {
      currentPlan: auth.plan,
      requiredPlans: ["pro", "enterprise"],
    });
  }
  await ensureAgentSeed();
  for (const featureKey of ["studio.editor.access", "studio.editor.ai_agent"]) {
    const decision = await evaluateFeaturePolicy(store, {
      orgId: auth.orgId,
      userId: auth.userId,
      featureKey,
    });
    if (!decision.allowed) {
      throw new AppError("PLAN_NOT_ELIGIBLE", "Pro Editor is not available on your current plan.", 403, {
        feature: featureKey,
        currentPlan: decision.currentPlan,
        requiredPlans: decision.requiredPlans,
      });
    }
  }
}

export interface Gate2ModelRuntime {
  use: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  customHeaders?: Record<string, string>;
}

export interface Gate2ModelPayload {
  id: string;
  provider: string;
  modelId: string;
  displayName: string;
  maxTokensPerRun: number;
  rateLimitPerMinute: number;
  isDefault: boolean;
  /** S2S-only runtime credentials for Gate 2 gateway execution. Never exposed to clients. */
  runtime?: Gate2ModelRuntime;
}

export interface Gate2RuntimeConfig {
  issuedAt: string;
  expiresAt: string;
  cacheTtlSeconds: number;
  plan: string;
  sessionTtlSeconds: number;
  defaultModel: string | null;
  models: Gate2ModelPayload[];
  quotas: {
    dailyRequestsPerUser: number;
    dailyTokensPerUser: number;
  };
  features: {
    publishEnabled: boolean;
    assetsEnabled: boolean;
    databaseEnabled: boolean;
    versionsEnabled: boolean;
    composerEnabled: boolean;
    harnessReadOnly: boolean;
  };
}

function resolveBuiltInRuntime(model: AiModelConfigRow): Gate2ModelRuntime | undefined {
  if (model.provider === "openai") {
    const apiKey = readEnv("OPENAI_API_KEY")?.trim() || null;
    return apiKey ? { use: "langchain_openai:ChatOpenAI", model: model.model_id, apiKey } : undefined;
  }
  if (model.provider === "anthropic") {
    const apiKey = readEnv("ANTHROPIC_API_KEY")?.trim() || null;
    return apiKey ? { use: "langchain_anthropic:ChatAnthropic", model: model.model_id, apiKey } : undefined;
  }
  if (model.provider === "google") {
    const apiKey = (readEnv("GOOGLE_API_KEY") || readEnv("GEMINI_API_KEY"))?.trim() || null;
    return apiKey ? { use: "langchain_google_genai:ChatGoogleGenerativeAI", model: model.model_id, apiKey } : undefined;
  }
  if (model.provider === "openrouter") {
    const apiKey = readEnv("OPENROUTER_API_KEY")?.trim() || null;
    return apiKey
      ? { use: "langchain_openai:ChatOpenAI", model: model.model_id, baseUrl: "https://openrouter.ai/api/v1", apiKey }
      : undefined;
  }
  return undefined;
}

function toModelPayload(model: AiModelConfigRow): Gate2ModelPayload {
  const runtime = resolveBuiltInRuntime(model);
  return {
    id: model.id,
    provider: model.provider,
    modelId: model.model_id,
    displayName: model.display_name,
    maxTokensPerRun: model.max_tokens_per_run,
    rateLimitPerMinute: model.rate_limit_per_minute,
    isDefault: Boolean(model.is_default),
    ...(runtime ? { runtime } : {}),
  };
}

/**
 * Builds the admin-controlled config pushed to DeerFlow. Only enabled models
 * explicitly allowed for the caller's plan are exposed; there is no silent
 * fallback to a disabled or unlisted model.
 */
export async function loadGate2Config(auth: AuthContext): Promise<Gate2RuntimeConfig> {
  const store = getStore();
  const [allowed, customModels, customProviderRows] = await Promise.all([
    store.availableModelsForPlan(auth.plan),
    listCustomStudioModels({ orgId: auth.orgId, plan: auth.plan }).catch(() => []),
    store.list<Record<string, unknown>>("custom_model_providers", { is_enabled: true }, { limit: 200 }).catch(() => []),
  ]);
  const providerRuntimeByKey = new Map<string, { baseUrl: string | null; apiKey: string | null; customHeaders: Record<string, string> }>();
  for (const row of customProviderRows) {
    const key = String(row.provider_key ?? "").trim();
    if (!key) continue;
    const rawBaseUrl = typeof row.base_url === "string" ? row.base_url.trim() : "";
    const baseUrl = rawBaseUrl ? rawBaseUrl.replace(/\/+$/, "") : null;
    const envVar = typeof row.api_key_env_var === "string" ? row.api_key_env_var.trim() : "";
    const apiKey = decryptProviderApiKey(row.encrypted_api_key, key) || (envVar ? readEnv(envVar)?.trim() || null : null);
    const customHeaders = decryptProviderHeaders(row.encrypted_headers, key);
    providerRuntimeByKey.set(key, { baseUrl, apiKey, customHeaders });
  }
  const builtInModels = allowed.filter((m) => m.is_enabled).map(toModelPayload);
  const seenModelIds = new Set(builtInModels.map((m) => m.modelId));
  const mergedCustomModels: Gate2ModelPayload[] = customModels
    .filter((m) => !seenModelIds.has(m.modelId))
    .map((m) => {
      const creds = providerRuntimeByKey.get(m.provider);
      const runtime: Gate2ModelRuntime | undefined =
        creds && (creds.apiKey || Object.keys(creds.customHeaders).length > 0)
          ? {
              use: "langchain_openai:ChatOpenAI",
              model: m.modelId,
              baseUrl: creds.baseUrl,
              apiKey: creds.apiKey,
              ...(Object.keys(creds.customHeaders).length > 0 ? { customHeaders: creds.customHeaders } : {}),
            }
          : undefined;
      return {
        id: m.id,
        provider: m.provider,
        modelId: m.modelId,
        displayName: m.displayName,
        maxTokensPerRun: m.maxTokens,
        rateLimitPerMinute: m.rateLimitPerMinute,
        isDefault: Boolean(m.isDefault),
        ...(runtime ? { runtime } : {}),
      };
    });
  const models = [...builtInModels, ...mergedCustomModels];
  const defaultModel = models.find((m) => m.isDefault)?.modelId ?? models[0]?.modelId ?? null;
  const now = Date.now();
  const cacheTtlSeconds = 60;
  return {
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + cacheTtlSeconds * 1000).toISOString(),
    cacheTtlSeconds,
    plan: auth.plan,
    sessionTtlSeconds: env.gate2SessionTtlSeconds,
    defaultModel,
    models,
    quotas: {
      dailyRequestsPerUser: env.gate2DailyRequestsPerUser,
      dailyTokensPerUser: env.gate2DailyTokensPerUser,
    },
    features: {
      publishEnabled: true,
      assetsEnabled: true,
      databaseEnabled: true,
      versionsEnabled: true,
      composerEnabled: true,
      harnessReadOnly: true,
    },
  };
}

function startOfUtcDayIso(date = new Date()): string {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0)).toISOString();
}

/** Fails closed with QUOTA_EXCEEDED when the caller's daily Gate 2 budget is exhausted. */
export async function assertGate2Quota(userId: string): Promise<void> {
  const store = getStore();
  const dayStart = startOfUtcDayIso();
  const events = await store.list<Record<string, unknown>>(
    "gate2_usage_events",
    { user_id: userId },
    { orderBy: "created_at", ascending: false, limit: 5000 },
  );
  let requests = 0;
  let tokens = 0;
  for (const event of events) {
    const createdAt = typeof event.created_at === "string" ? event.created_at : "";
    if (createdAt < dayStart) continue;
    requests += 1;
    tokens += Number(event.total_tokens ?? 0);
  }
  if (requests >= env.gate2DailyRequestsPerUser) {
    throw new AppError("QUOTA_EXCEEDED", "Daily Pro Editor request quota exceeded.", 429, {
      period: "day",
      limit: env.gate2DailyRequestsPerUser,
      used: requests,
    });
  }
  if (tokens >= env.gate2DailyTokensPerUser) {
    throw new AppError("QUOTA_EXCEEDED", "Daily Pro Editor token quota exceeded.", 429, {
      period: "day",
      limit: env.gate2DailyTokensPerUser,
      used: tokens,
    });
  }
}

/** Sanitized project payload for export (never includes template tables). */
export interface Gate2ProjectPayload {
  id: string;
  name: string;
  slug: string;
  status: string;
}

export function toGate2ProjectPayload(project: ProjectRow): Gate2ProjectPayload {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    status: project.status,
  };
}

export function toSanitizedGate2Files(files: Gate2ProjectFile[]): Gate2ProjectFile[] {
  return files.map((file) => ({ path: file.path, content: file.content, version: file.version ?? 1 }));
}

export function newGate2RequestId(): string {
  return randomUUID();
}

/**
 * Non-blocking config-invalidate push to DeerFlow. Fire-and-forget with a
 * short timeout so admin save latency is unaffected (well within 5 seconds).
 * Never logs secrets or request bodies.
 */
export function notifyGate2ConfigInvalidate(reason: string): void {
  if (!env.gate2Enabled || !env.gate2S2sHmacSecret) return;
  const editorUrl = env.gate2EditorUrl;
  if (!editorUrl) return;
  const body = JSON.stringify({ reason: reason.slice(0, 80), at: nowIso() });
  let headers: Record<string, string>;
  try {
    // DeerFlow's CSRF middleware double-submit check runs before route auth.
    // The S2S HMAC signature is the real authenticity boundary here; include a
    // constant matching cookie/header pair so the request reaches the handler.
    headers = {
      ...createGate2S2SHeaders(body),
      "X-CSRF-Token": "gate2-s2s",
      Cookie: "csrf_token=gate2-s2s",
    };
  } catch {
    return;
  }
  const timeout = Math.min(Math.max(env.gate2InternalTimeoutMs, 500), 2500);
  void fetch(`${editorUrl}/api/internal/gate2/config-invalidate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
    signal: AbortSignal.timeout(timeout),
    cache: "no-store",
  }).catch(() => undefined);
}
