import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import {
  approveSkillVersion,
  createSkillDraft,
  listSkillRegistry,
  listSkillVersions,
  pinSkillToSession,
  rejectSkillVersion,
  resolveSkillsForSession,
  submitSkillForReview,
  updateSkillDraftVersion,
} from "@getlayers/skills-registry";
import {
  assertPromptEntitled,
  createPromptDraft,
  listPromptTemplates,
  listPromptVersions,
  publishPromptVersion,
  renderPrompt,
  resolvePromptHierarchy,
  seedPlatformGuardrails,
  type PromptType,
} from "@getlayers/prompt-library";
import { checkFeature } from "@/features/entitlements/engine";
import { auditSecurity, requireReason } from "@/features/security/guard";
import { hasSecurityPermission, type SecurityPermission } from "@/lib/security-permissions";
import { ensurePhase36Seeds } from "./bootstrap";
import { resolveSessionScope } from "./graph-service";

function requirePermission(auth: AuthContext, permission: SecurityPermission): void {
  if (!auth.isPlatformAdmin || !hasSecurityPermission(auth, permission)) {
    throw new AppError("FORBIDDEN", `Permission "${permission}" is required.`, 403, { code: "SECURITY_PERMISSION_REQUIRED", permission });
  }
}

/* ------------------------------- Skills ------------------------------- */

export async function listAdminSkillsRegistry(auth: AuthContext): Promise<Record<string, unknown>> {
  requirePermission(auth, "security.policy.manage");
  await ensurePhase36Seeds();
  const skills = await listSkillRegistry();
  const withVersions: Array<Record<string, unknown>> = [];
  for (const skill of skills) {
    withVersions.push({ ...skill, versions: await listSkillVersions(String(skill.key)) });
  }
  const events = await getStore().list<Record<string, unknown>>("skill_lifecycle_events", {}, { orderBy: "created_at", ascending: false, limit: 100 });
  return { skills: withVersions, events };
}

export async function createAdminSkillDraft(auth: AuthContext, input: { key: string; name: string; description?: string; instructions: string; toolAllowlist: string[]; agentKeys: string[]; dependencies?: string[]; tier?: "standard" | "premium"; requiredFeatureKey?: string | null; reason?: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "skill.edit");
  await ensurePhase36Seeds();
  if (input.tier === "premium" || input.requiredFeatureKey === "studio.skill.premium") {
    await checkFeature({ orgId: auth.orgId, featureKey: "studio.skill.premium", userId: auth.userId, operation: "skill:premium" });
  }
  const version = await createSkillDraft({
    key: input.key,
    name: input.name,
    ...(input.description !== undefined ? { description: input.description } : {}),
    instructions: input.instructions,
    toolAllowlist: input.toolAllowlist,
    agentKeys: input.agentKeys,
    ...(input.dependencies ? { dependencies: input.dependencies } : {}),
    ...(input.tier ? { tier: input.tier } : {}),
    ...(input.requiredFeatureKey !== undefined ? { requiredFeatureKey: input.requiredFeatureKey } : {}),
    actorUserId: auth.userId,
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.skill.draft_created", targetType: "skill_version", targetId: String(version.id), reason: input.reason ?? null, metadata: { skillKey: input.key, version: version.version } });
  return version;
}

export async function updateAdminSkillDraft(auth: AuthContext, input: { skillKey: string; versionId: string; reason: string; name?: string; description?: string; instructions?: string; toolAllowlist?: string[]; agentKeys?: string[]; dependencies?: string[]; tier?: "standard" | "premium"; requiredFeatureKey?: string | null }): Promise<Record<string, unknown>> {
  requirePermission(auth, "skill.edit");
  await ensurePhase36Seeds();
  if (input.tier === "premium" || input.requiredFeatureKey === "studio.skill.premium") {
    await checkFeature({ orgId: auth.orgId, featureKey: "studio.skill.premium", userId: auth.userId, operation: "skill:premium" });
  }
  const reason = requireReason(input.reason, "update a skill draft");
  const version = await updateSkillDraftVersion({
    skillKey: input.skillKey,
    versionId: input.versionId,
    actorUserId: auth.userId,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    ...(input.toolAllowlist !== undefined ? { toolAllowlist: input.toolAllowlist } : {}),
    ...(input.agentKeys !== undefined ? { agentKeys: input.agentKeys } : {}),
    ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}),
    ...(input.tier !== undefined ? { tier: input.tier } : {}),
    ...(input.requiredFeatureKey !== undefined ? { requiredFeatureKey: input.requiredFeatureKey } : {}),
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.skill.draft_updated", targetType: "skill_version", targetId: input.versionId, reason, metadata: { skillKey: input.skillKey } });
  return version;
}

export async function submitAdminSkillForReview(auth: AuthContext, input: { skillKey: string; versionId: string; reason?: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "skill.edit");
  await ensurePhase36Seeds();
  const version = await submitSkillForReview({ skillKey: input.skillKey, versionId: input.versionId, actorUserId: auth.userId, ...(input.reason ? { reason: input.reason } : {}) });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.skill.submitted_for_review", targetType: "skill_version", targetId: input.versionId, reason: input.reason ?? null, metadata: { skillKey: input.skillKey } });
  return version;
}

export async function approveAdminSkillVersion(auth: AuthContext, input: { skillKey: string; versionId: string; reason: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "skill.approve");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "approve a skill version");
  const version = await approveSkillVersion({ skillKey: input.skillKey, versionId: input.versionId, actorUserId: auth.userId, reason });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.skill.approved", targetType: "skill_version", targetId: input.versionId, reason, metadata: { skillKey: input.skillKey, version: version.version } });
  return version;
}

export async function rejectAdminSkillVersion(auth: AuthContext, input: { skillKey: string; versionId: string; note: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "skill.approve");
  await ensurePhase36Seeds();
  const note = requireReason(input.note, "reject a skill version");
  const version = await rejectSkillVersion({ skillKey: input.skillKey, versionId: input.versionId, actorUserId: auth.userId, note });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.skill.rejected", targetType: "skill_version", targetId: input.versionId, reason: note, metadata: { skillKey: input.skillKey } });
  return version;
}

export async function pinStudioSkill(auth: AuthContext, input: { sessionId: string; skillKey: string; versionId?: string | null }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, input.sessionId);
  const registry = await getStore().getOne<Record<string, unknown>>("skill_registry", { key: input.skillKey });
  if (!registry) throw new AppError("NOT_FOUND", "Skill not found.", 404);
  if (registry.tier === "premium" || registry.required_feature_key === "studio.skill.premium") {
    await checkFeature({ orgId: auth.orgId, featureKey: "studio.skill.premium", userId: auth.userId, operation: "skill:premium" });
  }
  const pin = await pinSkillToSession({ orgId: auth.orgId, sessionId: input.sessionId, skillKey: input.skillKey, versionId: input.versionId ?? null, pinnedBy: auth.userId });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "studio.skill.pinned", targetType: "editor_session", targetId: input.sessionId, metadata: { skillKey: input.skillKey, versionId: input.versionId ?? null } });
  return pin;
}

export async function listStudioSessionSkills(auth: AuthContext, sessionId: string): Promise<Array<Record<string, unknown>>> {
  await ensurePhase36Seeds();
  await resolveSessionScope(auth, sessionId);
  return resolveSkillsForSession({ orgId: auth.orgId, sessionId });
}

/** Public (non-admin) list of approved/built-in skills available to pin in Studio. */
export async function listStudioAvailableSkills(): Promise<Array<Record<string, unknown>>> {
  await ensurePhase36Seeds();
  return (await listSkillRegistry())
    .filter((skill) => Boolean(skill.current_version_id))
    .map((skill) => {
      const versions = Array.isArray(skill.versions) ? (skill.versions as Array<Record<string, unknown>>) : [];
      const current = versions.find((version) => String(version.id) === String(skill.current_version_id));
      return {
        key: String(skill.key),
        name: String(skill.name),
        description: String(skill.description ?? ""),
        tier: String(skill.tier ?? "standard"),
        status: String(skill.status ?? "approved"),
        current_version_id: skill.current_version_id ?? null,
        current_version: current?.version ?? null,
        updated_at: skill.updated_at ?? null,
      };
    });
}

/* ------------------------------- Prompts ------------------------------- */

export async function listAdminPrompts(auth: AuthContext): Promise<Record<string, unknown>> {
  requirePermission(auth, "security.policy.manage");
  await ensurePhase36Seeds();
  await seedPlatformGuardrails();
  const templates = await listPromptTemplates();
  const withVersions: Array<Record<string, unknown>> = [];
  for (const template of templates) {
    withVersions.push({ ...template, versions: await listPromptVersions(String(template.key)) });
  }
  return { templates: withVersions };
}

export async function createAdminPromptDraft(auth: AuthContext, input: { key: string; name: string; type: PromptType; description?: string; tier?: "standard" | "premium"; requiredFeatureKey?: string | null; ownerAgentKey?: string | null; ownerSkillKey?: string | null; template: string; variables?: string[]; toolAllowlist?: string[]; reason: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "prompt.manage");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "create a prompt draft");
  if (input.type === "guardrail") throw new AppError("GUARDRAIL_IMMUTABLE", "Guardrail prompts are platform-owned and immutable.", 403);
  if (input.tier === "premium" || input.requiredFeatureKey === "studio.prompt.premium") {
    await checkFeature({ orgId: auth.orgId, featureKey: "studio.prompt.premium", userId: auth.userId, operation: "prompt:premium" });
  }
  const version = await createPromptDraft({
    key: input.key,
    name: input.name,
    type: input.type,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.tier ? { tier: input.tier } : {}),
    ...(input.requiredFeatureKey !== undefined ? { requiredFeatureKey: input.requiredFeatureKey } : {}),
    ...(input.ownerAgentKey !== undefined ? { ownerAgentKey: input.ownerAgentKey } : {}),
    ...(input.ownerSkillKey !== undefined ? { ownerSkillKey: input.ownerSkillKey } : {}),
    template: input.template,
    ...(input.variables ? { variables: input.variables } : {}),
    ...(input.toolAllowlist ? { toolAllowlist: input.toolAllowlist } : {}),
    actorUserId: auth.userId,
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.prompt.draft_created", targetType: "prompt_version", targetId: String(version.id), reason, metadata: { promptKey: input.key, type: input.type } });
  return version;
}

export async function publishAdminPromptVersion(auth: AuthContext, input: { promptKey: string; versionId: string; reason: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "prompt.manage");
  await ensurePhase36Seeds();
  const reason = requireReason(input.reason, "publish a prompt version");
  const published = await publishPromptVersion({ promptKey: input.promptKey, versionId: input.versionId, actorUserId: auth.userId, reason });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "admin.prompt.published", targetType: "prompt_version", targetId: input.versionId, reason, metadata: { promptKey: input.promptKey } });
  return published;
}

export async function previewStudioPrompt(auth: AuthContext, input: { promptKey: string; variables?: Record<string, string>; userInput?: string; agentKey?: string; skillKey?: string }): Promise<Record<string, unknown>> {
  requirePermission(auth, "prompt.manage");
  await ensurePhase36Seeds();
  await assertPromptEntitled(auth.orgId, input.promptKey, auth.userId);
  const rendered = await renderPrompt({
    orgId: auth.orgId,
    key: input.promptKey,
    variables: input.variables ?? {},
    userId: auth.userId,
  });
  const hierarchy = await resolvePromptHierarchy({
    orgId: auth.orgId,
    userId: auth.userId,
    ...(input.variables ? { variables: input.variables } : {}),
    ...(input.agentKey ? { agent: [input.agentKey] } : {}),
    ...(input.skillKey ? { skill: [input.skillKey] } : {}),
    ...(input.userInput ? { userInput: input.userInput } : {}),
  });
  return { rendered, hierarchy };
}

export async function listStudioPromptTemplates(auth: AuthContext): Promise<Array<Record<string, unknown>>> {
  await ensurePhase36Seeds();
  return listPromptTemplates().then((rows) => rows.filter((row) => row.active !== false));
}

/** Session-safe prompt resolution for the Studio runtime (server-side only, entitlement enforced). */
export async function resolveStudioPromptSafe(auth: AuthContext, input: { promptKey?: string; key?: string; variables?: Record<string, string>; userInput?: string; agentKey?: string; skillKey?: string; taskKey?: string }): Promise<Record<string, unknown>> {
  await ensurePhase36Seeds();
  await seedPlatformGuardrails();
  const requestedKey = input.promptKey ?? input.key;
  if (requestedKey) {
    await assertPromptEntitled(auth.orgId, requestedKey, auth.userId);
    const rendered = await renderPrompt({
      orgId: auth.orgId,
      key: requestedKey,
      variables: input.variables ?? {},
      userId: auth.userId,
    });
    const hierarchy = await resolvePromptHierarchy({
      orgId: auth.orgId,
      userId: auth.userId,
      ...(input.variables ? { variables: input.variables } : {}),
      ...(input.agentKey ? { agent: [input.agentKey] } : {}),
      ...(input.skillKey ? { skill: [input.skillKey] } : {}),
      ...(input.taskKey ? { task: [input.taskKey] } : {}),
      ...(input.userInput ? { userInput: input.userInput } : {}),
    });
    return { rendered, hierarchy };
  }
  const hierarchy = await resolvePromptHierarchy({
    orgId: auth.orgId,
    userId: auth.userId,
    ...(input.variables ? { variables: input.variables } : {}),
    ...(input.agentKey ? { agent: [input.agentKey] } : {}),
    ...(input.skillKey ? { skill: [input.skillKey] } : {}),
    ...(input.taskKey ? { task: [input.taskKey] } : {}),
    ...(input.userInput ? { userInput: input.userInput } : {}),
  });
  return { hierarchy };
}
