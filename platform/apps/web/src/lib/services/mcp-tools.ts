import { z } from "zod";
import { verifyToken } from "@clerk/backend";
import { getStore, publicTemplate } from "@getlayers/db";
import {
  AppError,
  isAppError,
  validateProjectPath,
  type AuthContext,
  type McpAuditStatus,
  type OrganizationRow,
  type ProfileRow,
} from "@getlayers/shared";
import { runAiEdit } from "./ai-pipeline";
import { deployProject } from "./deploy";
import { createSignedPreviewUrl } from "../preview-token";
import { checkRateLimit } from "../rate-limit";
import { env } from "../env";
import { checkFeature } from "@/features/entitlements/engine";

const empty = z.object({}).default({});
const listTemplatesArgs = z.object({
  search: z.string().max(120).optional(),
  category: z.string().max(60).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
const createProjectArgs = z.object({
  templateId: z.string().optional(),
  templateSlug: z.string().optional(),
  name: z.string().min(2).max(80).optional(),
});
const projectArgs = z.object({ projectId: z.string().min(1) });
const readFileArgs = z.object({ projectId: z.string().min(1), path: z.string().min(1).max(240) });
const aiEditArgs = z.object({
  projectId: z.string().min(1),
  prompt: z.string().min(2).max(8000),
  modelConfigId: z.string().optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});
const deployArgs = z.object({
  projectId: z.string().min(1),
  provider: z.enum(["local", "vercel"]).optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
});
const listDeploymentsArgs = z.object({ projectId: z.string().optional() });

export const MCP_TOOL_NAMES = [
  "abhihideveloper_start",
  "list_templates",
  "create_project_from_template",
  "list_projects",
  "get_project",
  "read_file",
  "apply_ai_edit",
  "get_preview_url",
  "deploy_project",
  "list_deployments",
  "get_usage",
] as const;

function appUrl(): string {
  return env.appUrl;
}

function redact(value: unknown): string {
  try {
    const text = JSON.stringify(value ?? {});
    return text.replace(/("(?:token|secret|authorization|apiKey|password)"\s*:\s*")[^"]+(")/gi, "$1[redacted]$2").slice(0, 1000);
  } catch {
    return "{}";
  }
}

/**
 * Authenticates MCP calls. Two credential types are accepted:
 *  1. Workspace API keys (`gl_mcp_…`), hashed in mcp_api_keys.
 *  2. Clerk OAuth access tokens (JWT) issued through Clerk's MCP server flow.
 *     Signature/issuer/expiry are verified by Clerk; `aud` must match the
 *     configured MCP audience and the token must be scoped to an organization.
 */
async function buildAuthForMcp(rawKey: string): Promise<AuthContext> {
  const store = getStore();
  if (rawKey.startsWith("gl_mcp_")) {
    const resolved = await store.resolveMcpApiKey(rawKey);
    if (!resolved) {
      await store.writeAudit({
        org_id: null,
        actor_user_id: null,
        action: "mcp.auth_failed",
        resource_type: "mcp_api_key",
        resource_id: null,
        metadata: { reason: "Invalid, revoked or suspended API key" },
      });
      throw new AppError("UNAUTHENTICATED", "Invalid or revoked MCP API key. Create a new key in Dashboard → MCP.", 401);
    }
    const profile = resolved.userId ? await store.getProfile(resolved.userId) : null;
    const memberCount = await store.count("organization_members", { org_id: resolved.org.id });
    return {
      userId: resolved.userId ?? profile?.id ?? "mcp-agent",
      orgId: resolved.org.id,
      role: memberCount > 0 ? "member" : "owner",
      plan: resolved.plan,
      email: profile?.email ?? "mcp@abhihideveloper.local",
      displayName: profile?.display_name ?? "MCP client",
      isPlatformAdmin: false,
      isDemo: false,
    };
  }

  // Clerk OAuth access token path (fail closed).
  if (!env.clerkSecretKey) throw new AppError("UNAUTHENTICATED", "Clerk OAuth is not configured for MCP.", 401);
  let payload: Record<string, unknown>;
  try {
    payload = (await verifyToken(rawKey, { secretKey: env.clerkSecretKey })) as unknown as Record<string, unknown>;
  } catch {
    throw new AppError("UNAUTHENTICATED", "Invalid or expired MCP access token. Re-authorize your MCP client.", 401);
  }
  const expectedAudience = env.mcpOauthAudience ?? env.mcpPublicUrl;
  const rawAud = payload.aud;
  const audiences = Array.isArray(rawAud) ? rawAud.map(String) : rawAud ? [String(rawAud)] : [];
  if (!audiences.includes(expectedAudience)) {
    throw new AppError("UNAUTHENTICATED", `MCP token audience mismatch. Re-authorize with "${expectedAudience}" as the resource.`, 401, { expectedAudience });
  }
  const v2Org = payload.o && typeof payload.o === "object" ? (payload.o as Record<string, unknown>) : {};
  const clerkOrgId = (typeof payload.org_id === "string" && payload.org_id) || (typeof v2Org.id === "string" && v2Org.id) || "";
  const clerkUserId = typeof payload.sub === "string" ? payload.sub : "";
  if (!clerkOrgId) throw new AppError("FORBIDDEN", "MCP tokens must be scoped to an organization. Select an organization and re-authorize.", 403);
  if (!clerkUserId) throw new AppError("UNAUTHENTICATED", "MCP token is missing a subject.", 401);
  const org = await store.getOne<OrganizationRow>("organizations", { clerk_org_id: clerkOrgId });
  if (!org) throw new AppError("FORBIDDEN", "No workspace is linked to this Clerk organization yet. Sign in once to provision it.", 403);
  if (org.suspended_at) throw new AppError("FORBIDDEN", "This workspace is suspended.", 403);
  const profile = await store.getOne<ProfileRow>("profiles", { clerk_user_id: clerkUserId });
  const rawRole = (typeof payload.org_role === "string" && payload.org_role) || (typeof v2Org.rol === "string" && v2Org.rol) || "member";
  const role: AuthContext["role"] = rawRole === "owner" || rawRole === "org:owner" ? "owner" : rawRole === "org:admin" || rawRole === "admin" ? "admin" : "member";
  return {
    userId: profile?.id ?? clerkUserId,
    orgId: org.id,
    role,
    plan: org.plan,
    email: profile?.email ?? (typeof payload.email === "string" ? payload.email : "mcp@abhihideveloper.local"),
    displayName: profile?.display_name ?? "MCP OAuth client",
    isPlatformAdmin: false,
    isDemo: false,
  };
}

async function dispatch(tool: string, rawArgs: unknown, auth: AuthContext): Promise<unknown> {
  const store = getStore();
  const base = appUrl();
  switch (tool) {
    // Legacy alias kept so existing MCP clients continue working while the public brand is ABHIBHIDEVELOPER.
    case "abhihideveloper_start":
    case "getlayers_start": {
      empty.parse(rawArgs ?? {});
      const [entitlements, models, flags, figmaFrames] = await Promise.all([
        store.getEntitlements(auth.orgId),
        store.availableModelsForPlan(auth.plan),
        store.listFeatureFlags(),
        store.list("figma_frames", { org_id: auth.orgId }),
      ]);
      return {
        guide:
          "You are connected to ABHIBHIDEVELOPER Studio through MCP. Start here once per session. Workflow: (1) list_templates, (2) create_project_from_template, (3) read_file or apply_ai_edit with a plain-English prompt, (4) get_preview_url, (5) deploy_project. Every tool call is scoped to the authenticated workspace and audited. Prefer small, specific edit prompts. Use idempotency keys on retried mutations.",
        modes: ["search_pick", "extend", "build_unique", "figma_rebuild", "saved_look_rebuild"],
        vocabulary: {
          template: "A published, build-verified starter site that can be forked into a project.",
          project: "A forked, editable copy of a template owned by this workspace.",
          ai_edit: "A prompt-driven change applied to project files, versioned and entitlement-checked.",
          deployment: "An immutable snapshot of project files published to a hosting URL.",
          model: "An admin-approved AI model; disabled or plan-restricted models are never called.",
          preview: "A short-lived signed URL rendering the current working files in an opaque sandbox.",
        },
        environment: {
          workspace: auth.displayName,
          plan: auth.plan,
          appUrl: base,
          mcpUrl: env.mcpPublicUrl,
          auth: "bearer_api_key",
          entitlements: entitlements.map((e) => ({ feature: e.feature, used: e.used_value, limit: e.limit_value })),
          availableModels: models.map((m) => ({ id: m.id, displayName: m.display_name, provider: m.provider, modelId: m.model_id })),
          connectedFigmaFiles: figmaFrames,
          featureFlags: Object.fromEntries(flags.map((f) => [f.key, f.enabled])),
          recommendedMode: "search_pick",
        },
      };
    }
    case "list_templates": {
      const args = listTemplatesArgs.parse(rawArgs ?? {});
      const templates = await store.listTemplates({
        publishedOnly: true,
        ...(args.search !== undefined ? { search: args.search } : {}),
        ...(args.category !== undefined ? { category: args.category } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      return {
        templates: templates.map((t) => ({ ...publicTemplate(t), studioUrl: `${base}/templates/${t.slug}` })),
        count: templates.length,
      };
    }
    case "create_project_from_template": {
      const args = createProjectArgs.parse(rawArgs ?? {});
      let templateId = args.templateId;
      if (!templateId && args.templateSlug) {
        const tpl = await store.getTemplateBySlug(args.templateSlug);
        templateId = tpl?.id;
      }
      if (!templateId) throw new AppError("VALIDATION_ERROR", "Pass either templateId or templateSlug. Call list_templates first.");
      const project = await store.createProjectFromTemplate({ orgId: auth.orgId, userId: auth.userId, templateId, ...(args.name !== undefined ? { name: args.name } : {}) });
      return {
        project: { id: project.id, name: project.name, slug: project.slug, status: project.status, templateId: project.template_id },
        studioUrl: `${base}/studio/${project.id}`,
        nextStep: "Call apply_ai_edit with this projectId and a plain-English prompt.",
      };
    }
    case "list_projects": {
      empty.parse(rawArgs ?? {});
      const projects = await store.listProjects(auth.orgId);
      return {
        projects: projects.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          status: p.status,
          deployedUrl: p.deployed_url,
          lastActivityAt: p.last_activity_at,
          studioUrl: `${base}/studio/${p.id}`,
        })),
      };
    }
    case "get_project": {
      const args = projectArgs.parse(rawArgs ?? {});
      const project = await store.getProjectForOrg(args.projectId, auth.orgId);
      const [files, deployments] = await Promise.all([store.getProjectFiles(project.id), store.listDeployments(project.id)]);
      return {
        project: { id: project.id, name: project.name, slug: project.slug, status: project.status, description: project.description, deployedUrl: project.deployed_url, createdAt: project.created_at, updatedAt: project.updated_at },
        files: files.map((f) => ({ path: f.path, version: f.version, bytes: f.content.length, updatedAt: f.updated_at })),
        latestDeployment: deployments[0] ? { id: deployments[0].id, status: deployments[0].status, url: deployments[0].url, createdAt: deployments[0].created_at } : null,
        studioUrl: `${base}/studio/${project.id}`,
      };
    }
    case "read_file": {
      const args = readFileArgs.parse(rawArgs ?? {});
      const project = await store.getProjectForOrg(args.projectId, auth.orgId);
      const path = validateProjectPath(args.path);
      const files = await store.getProjectFiles(project.id);
      const file = files.find((f) => f.path === path);
      if (!file) throw new AppError("NOT_FOUND", `File ${path} does not exist in this project.`, 404);
      return { path: file.path, content: file.content, version: file.version, updatedAt: file.updated_at };
    }
    case "apply_ai_edit": {
      const args = aiEditArgs.parse(rawArgs ?? {});
      const result = await runAiEdit({ auth, projectId: args.projectId, prompt: args.prompt, modelConfigId: args.modelConfigId, idempotencyKey: args.idempotencyKey });
      return {
        runId: result.run.id,
        status: result.run.status,
        message: result.assistantMessage.content,
        model: result.model.display_name,
        changedFiles: result.changed.map((c) => ({ path: c.path, op: c.op, summary: c.summary })),
        tokens: { input: result.run.token_input, output: result.run.token_output },
        idempotentReplay: result.idempotent,
        studioUrl: `${base}/studio/${result.project.id}`,
        nextStep: "Call get_preview_url to review, then deploy_project when ready.",
      };
    }
    case "get_preview_url": {
      const args = projectArgs.parse(rawArgs ?? {});
      const project = await store.getProjectForOrg(args.projectId, auth.orgId);
      const signed = createSignedPreviewUrl(project.id, 900, { orgId: auth.orgId, userId: auth.userId });
      return { projectId: project.id, previewUrl: signed.url, expiresAt: signed.expiresAt, note: "Short-lived workspace-bound signed preview. The page runs in an opaque CSP sandbox." };
    }
    case "deploy_project": {
      const args = deployArgs.parse(rawArgs ?? {});
      const result = await deployProject({ auth, projectId: args.projectId, provider: args.provider, idempotencyKey: args.idempotencyKey });
      return {
        deploymentId: result.deployment.id,
        status: result.deployment.status,
        provider: result.deployment.provider,
        url: result.deployment.url,
        idempotentReplay: result.idempotent,
        logs: (result.deployment.logs ?? "").slice(0, 2000),
        studioUrl: `${base}/studio/${result.project.id}`,
      };
    }
    case "list_deployments": {
      const args = listDeploymentsArgs.parse(rawArgs ?? {});
      let rows;
      if (args.projectId) {
        const project = await store.getProjectForOrg(args.projectId, auth.orgId);
        rows = await store.listDeployments(project.id);
      } else {
        rows = await store.listDeploymentsForOrg(auth.orgId);
      }
      return {
        deployments: rows.map((d) => ({ id: d.id, projectId: d.project_id, status: d.status, provider: d.provider, url: d.url, createdAt: d.created_at, finishedAt: d.finished_at })),
      };
    }
    case "get_usage": {
      empty.parse(rawArgs ?? {});
      const org = await store.requireOrg(auth.orgId);
      const entitlements = await store.getEntitlements(org.id);
      const projects = await store.listProjects(org.id);
      const deployments = await store.listDeploymentsForOrg(org.id);
      const mcpCalls = await store.count("mcp_tool_audit", { org_id: org.id });
      return {
        plan: org.plan,
        planStatus: org.plan_status,
        currentPeriodEnd: org.plan_current_period_end,
        entitlements: entitlements.map((e) => ({ feature: e.feature, used: e.used_value, limit: e.limit_value, remaining: Math.max(0, e.limit_value - e.used_value), periodEnd: e.period_end })),
        projects: projects.length,
        deployments: deployments.length,
        mcpCalls,
      };
    }
    default:
      throw new AppError("VALIDATION_ERROR", `Unknown MCP tool "${tool}". Available tools: ${MCP_TOOL_NAMES.join(", ")}.`, 400);
  }
}

export async function executeMcpTool(input: { rawKey: string; tool: string; args?: unknown }): Promise<{ ok: true; result: unknown } | { ok: false; response: Response }> {
  const store = getStore();
  const started = Date.now();
  let auth: AuthContext | null = null;
  try {
    if (!input.rawKey) throw new AppError("UNAUTHENTICATED", "Missing MCP API key. Send Authorization: Bearer gl_mcp_…", 401);
    auth = await buildAuthForMcp(input.rawKey);
    if (!(await store.isFeatureEnabled("mcp", true))) {
      throw new AppError("FORBIDDEN", "MCP access is temporarily disabled by the platform admin.", 503);
    }
    await checkFeature({ orgId: auth.orgId, featureKey: "mcp_access", userId: auth.userId, operation: `mcp:${input.tool}` });
    await store.checkEntitlement(auth.orgId, "mcp_access", 1);
    const limit = auth.plan === "enterprise" ? 300 : 120;
    const rate = await checkRateLimit(`mcp:${auth.orgId}`, limit, 60_000);
    if (!rate.allowed) {
      throw new AppError("RATE_LIMITED", `MCP rate limit reached (${limit} calls/minute on the ${auth.plan} plan). Retry shortly.`, 429, { retryAfterSeconds: Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000)) });
    }
    const result = await dispatch(input.tool, input.args ?? {}, auth);
    await store.writeMcpAudit({
      org_id: auth.orgId,
      user_id: auth.userId,
      tool_name: input.tool,
      input_summary: redact(input.args),
      output_summary: redact(result),
      latency_ms: Date.now() - started,
      status: "ok",
    });
    return { ok: true, result };
  } catch (error) {
    let status: McpAuditStatus = "error";
    if (isAppError(error) && ["ENTITLEMENT_REQUIRED", "RATE_LIMITED", "FORBIDDEN", "UNAUTHENTICATED", "MODEL_NOT_AVAILABLE", "MODEL_DISABLED"].includes(error.code)) status = "denied";
    if (auth) {
      await store.writeMcpAudit({
        org_id: auth.orgId,
        user_id: auth.userId,
        tool_name: input.tool || "unknown",
        input_summary: redact(input.args),
        output_summary: redact({ error: error instanceof Error ? error.message : "Unknown error" }),
        latency_ms: Date.now() - started,
        status,
      });
    }
    const response = isAppError(error)
      ? Response.json({ error: { code: error.code, message: error.message, details: error.details } }, { status: error.status })
      : Response.json({ error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : "MCP tool failed" } }, { status: 500 });
    return { ok: false, response };
  }
}
