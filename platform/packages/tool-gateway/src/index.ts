import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { detectExfiltration, detectSourceDisclosure, redactSecrets, verifyToolIntent } from "@getlayers/context-security";
import { verifySkillIntegrity, type SkillManifest } from "@getlayers/skills";

export type GatewayToolKind = "mcp" | "connector" | "skill";

export interface GatewayGrant {
  id: string;
  kind: "mcp" | "connector";
  toolId: string;
  scopes: string[];
  expiresAt: string;
  revokedAt: string | null;
}

export interface GatewayContext {
  orgId: string;
  userId: string;
  editorSessionId: string;
  workspaceId: string;
  featureCheck: (featureKey: string) => Promise<void>;
  grants: GatewayGrant[];
  rateLimit: (key: string) => Promise<void>;
  adminPolicyEnabled: boolean;
  sessionSuspended: boolean;
}

export interface GatewayAdapterInput {
  toolId: string;
  input: Record<string, unknown>;
  context: GatewayContext;
  scopes: string[];
  toolVersion?: string | null;
}

export interface GatewayToolAdapter {
  kind: GatewayToolKind;
  /** Input schema per tool id or `*` default. */
  schemaFor(toolId: string): z.ZodType<unknown> | null;
  /** Optional server/tool metadata verification. */
  verifyTool?(input: GatewayAdapterInput): Promise<{ ok: boolean; reason?: string }>;
  execute(input: GatewayAdapterInput): Promise<unknown>;
}

export interface GatewayAuditRecord {
  kind: GatewayToolKind;
  toolId: string;
  toolVersion: string | null;
  sessionId: string;
  orgId: string;
  userId: string;
  policyResult: "allowed" | "denied";
  code: string;
  inputSummary: string;
  outputSummary: string;
  occurredAt: string;
}

export interface GatewayExecutionResult {
  ok: true;
  kind: GatewayToolKind;
  toolId: string;
  sanitizedSummary: string;
  data: unknown;
  audit: GatewayAuditRecord;
}

export interface SkillGatewayRecord {
  manifest: SkillManifest;
  manifestHash: string;
  enabled: boolean;
}

export interface GatewayDependencies {
  adapters: Partial<Record<GatewayToolKind, GatewayToolAdapter>>;
  skills: Array<SkillGatewayRecord>;
  audit: (record: GatewayAuditRecord) => Promise<void> | void;
  now?: () => number;
}

function activeGrant(grants: GatewayGrant[], kind: "mcp" | "connector", toolId: string, now: number): GatewayGrant | null {
  return (
    grants.find((grant) => {
      if (grant.kind !== kind || grant.toolId !== toolId) return false;
      if (grant.revokedAt) return false;
      return Date.parse(grant.expiresAt) > now;
    }) ?? null
  );
}

/**
 * Unified capability gateway (Phase 30). All MCP, connector and skill calls from the agent pass here:
 * identity/workspace verification, entitlement check, session grant/least privilege, schema validation,
 * intent & exfiltration risk checks, skill integrity, output redaction/source-disclosure protection and audit.
 */
export async function executeGatewayTool(
  request: { kind: GatewayToolKind; toolId: string; input: Record<string, unknown>; requestedScopes?: string[]; toolVersion?: string | null },
  context: GatewayContext,
  deps: GatewayDependencies,
): Promise<GatewayExecutionResult> {
  const now = deps.now?.() ?? Date.now();
  const occurredAt = new Date(now).toISOString();
  const deny = async (code: string, message: string): Promise<never> => {
    await deps.audit({ kind: request.kind, toolId: request.toolId, toolVersion: request.toolVersion ?? null, sessionId: context.editorSessionId, orgId: context.orgId, userId: context.userId, policyResult: "denied", code, inputSummary: redactSecrets(JSON.stringify(request.input ?? {})).text.slice(0, 300), outputSummary: "", occurredAt });
    throw new AppError(code as never, message, code === "GRANT_REQUIRED" ? 403 : code === "INTEGRITY_MISMATCH" ? 409 : 403);
  };

  if (!context.orgId || !context.userId || !context.editorSessionId || !context.workspaceId) await deny("FORBIDDEN", "Missing identity or workspace context.");
  if (context.sessionSuspended) await deny("SESSION_TERMINATED", "The editor session is suspended or terminated.");
  if (!context.adminPolicyEnabled) await deny("FORBIDDEN", "Admin policy disables this capability.");
  const featureKey = request.kind === "connector" ? "studio.editor.connectors" : request.kind === "mcp" ? "studio.editor.mcp" : "studio.editor.skills";
  await context.featureCheck(featureKey);
  await context.rateLimit(`tool:${context.editorSessionId}:${request.kind}:${request.toolId}`);

  const intent = verifyToolIntent({ tool: `${request.kind}.${request.toolId}`, args: request.input, instructionLevel: "system_agent" });
  if (!intent.allowed) await deny(intent.code === "OK" ? "PROHIBITED_OPERATION" : intent.code, intent.reason);
  const exfil = detectExfiltration({ action: `${request.kind}.${request.toolId}`, text: JSON.stringify(request.input ?? {}) });
  if (exfil.detected) await deny("PROHIBITED_OPERATION", exfil.reason);

  let scopes: string[] = [];
  let skillManifest: SkillManifest | null = null;
  if (request.kind === "connector" || request.kind === "mcp") {
    const grant = activeGrant(context.grants, request.kind, request.toolId, now);
    if (!grant) await deny("GRANT_REQUIRED", `A session-scoped ${request.kind} grant is required for this tool.`);
    const requested = request.requestedScopes ?? grant!.scopes;
    const missing = requested.filter((scope) => !grant!.scopes.includes(scope) && !grant!.scopes.includes("*"));
    if (missing.length > 0) await deny("GRANT_REQUIRED", `Session grant does not include scopes: ${missing.join(", ")}.`);
    scopes = grant!.scopes;
  } else {
    const skill = deps.skills.find((item) => item.manifest.key === request.toolId);
    if (!skill) await deny("NOT_FOUND", "Skill not found.");
    if (!skill!.enabled) await deny("FORBIDDEN", "Skill is not enabled for this session.");
    try {
      skillManifest = verifySkillIntegrity(skill!.manifest, skill!.manifestHash);
    } catch (error) {
      await deny("INTEGRITY_MISMATCH", error instanceof Error ? error.message : "Skill integrity verification failed.");
    }
  }

  const adapter = deps.adapters[request.kind];
  if (!adapter) await deny("PROVIDER_NOT_CONFIGURED", `${request.kind} capability adapter is not configured.`);
  if (adapter!.verifyTool) {
    const verified = await adapter!.verifyTool({ toolId: request.toolId, input: request.input, context, scopes, toolVersion: request.toolVersion ?? null });
    if (!verified.ok) await deny("FORBIDDEN", verified.reason ?? "Tool identity verification failed.");
  }
  const schema = adapter!.schemaFor(request.toolId);
  let validatedInput = request.input as Record<string, unknown>;
  if (schema) {
    const parsed = schema.safeParse(request.input);
    if (!parsed.success) await deny("VALIDATION_ERROR", `Input validation failed for ${request.kind}.${request.toolId}.`);
    validatedInput = parsed.data as Record<string, unknown>;
  }

  let rawResult: unknown;
  try {
    rawResult = await adapter!.execute({ toolId: request.toolId, input: validatedInput, context, scopes, toolVersion: request.toolVersion ?? null });
  } catch (error) {
    const safeMessage = redactSecrets(error instanceof Error ? error.message : "Tool execution failed.").text.slice(0, 300);
    if (error instanceof AppError) {
      await deps.audit({ kind: request.kind, toolId: request.toolId, toolVersion: request.toolVersion ?? null, sessionId: context.editorSessionId, orgId: context.orgId, userId: context.userId, policyResult: "denied", code: error.code, inputSummary: redactSecrets(JSON.stringify(request.input ?? {})).text.slice(0, 300), outputSummary: "", occurredAt });
      const disclosure = detectSourceDisclosure(safeMessage);
      throw new AppError(error.code, disclosure.blocked ? "Tool execution failed; details withheld by output policy." : safeMessage, error.status);
    }
    throw new AppError("PROVIDER_ERROR", detectSourceDisclosure(safeMessage).blocked ? "Tool execution failed; details withheld by output policy." : safeMessage, 502);
  }

  const serialized = typeof rawResult === "string" ? rawResult : JSON.stringify(rawResult ?? null);
  const redacted = redactSecrets(serialized);
  const disclosure = detectSourceDisclosure(redacted.text);
  if (disclosure.blocked) {
    await deny("OUTPUT_BLOCKED", `Tool output was blocked because it contains restricted content (${disclosure.reasons.join(", ")}).`);
  }
  const sanitizedSummary = skillManifest
    ? `Skill ${skillManifest.key}@${skillManifest.version} executed.`
    : `Tool ${request.kind}.${request.toolId} executed successfully.`;
  const audit: GatewayAuditRecord = {
    kind: request.kind,
    toolId: request.toolId,
    toolVersion: request.toolVersion ?? skillManifest?.version ?? null,
    sessionId: context.editorSessionId,
    orgId: context.orgId,
    userId: context.userId,
    policyResult: "allowed",
    code: "OK",
    inputSummary: redactSecrets(JSON.stringify(request.input ?? {})).text.slice(0, 300),
    outputSummary: sanitizedSummary,
    occurredAt,
  };
  await deps.audit(audit);
  return { ok: true, kind: request.kind, toolId: request.toolId, sanitizedSummary, data: skillManifest ? { instructions: skillManifest.instructions, permissions: skillManifest.permissions, dependencies: skillManifest.dependencies } : redactedSafeData(rawResult), audit };
}

function redactedSafeData(value: unknown): unknown {
  const serialized = JSON.stringify(value ?? null);
  if (detectSourceDisclosure(serialized).blocked || redactSecrets(serialized).redactions > 0) {
    return { redacted: true, summary: "Result withheld by output policy." };
  }
  return value;
}

export const connectorInputSchemas: Record<string, z.ZodType<unknown>> = {
  "supabase.list_projects": z.object({}).passthrough(),
  "supabase.run_query": z.object({ table: z.string().min(1).max(80), limit: z.number().int().min(1).max(200).optional() }),
  "github.list_repos": z.object({}).passthrough(),
  "github.get_repo": z.object({ repo: z.string().min(1).max(160) }),
  "github.list_commits": z.object({ repo: z.string().min(1).max(160) }),
  "vercel.list_projects": z.object({}).passthrough(),
  "stripe.list_customers": z.object({}).passthrough(),
  "cloudflare.list_zones": z.object({}).passthrough(),
};
