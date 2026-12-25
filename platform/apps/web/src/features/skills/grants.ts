import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { computeManifestHash, validateSkillManifest, verifySkillIntegrity } from "@getlayers/skills";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { assertSessionUsable } from "@/features/agent/sessions";
import { assertGlobalControlEnabled, assertRuntimeAccessAllowed, auditSecurity, emitRuntimeEvent } from "@/features/security/guard";
import { checkFeature } from "@/features/entitlements/engine";

function nowIso(): string {
  return new Date().toISOString();
}

async function assertSessionOwner(auth: AuthContext, sessionId: string): Promise<Record<string, unknown>> {
  const session = await assertSessionUsable(auth.orgId, sessionId);
  if (String(session.user_id) !== auth.userId && auth.role === "member") throw new AppError("FORBIDDEN", "You can only manage grants for your own editor session.", 403);
  return session;
}

export async function listAgentSkills(): Promise<Array<Record<string, unknown>>> {
  await ensureAgentSeed();
  const rows = await getStore().list<Record<string, unknown>>("agent_skills", { active: true }, { orderBy: "name", ascending: true, limit: 200 });
  return rows.map((row) => {
    const manifest = (row.manifest ?? {}) as Record<string, unknown>;
    return {
      id: String(row.id),
      key: String(row.key),
      name: String(row.name),
      version: String(row.version),
      description: String(row.description ?? ""),
      status: String(row.status),
      tier: String(row.tier ?? "built_in"),
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
      dependencies: Array.isArray(manifest.dependencies) ? manifest.dependencies : [],
      manifestHash: String(row.manifest_hash),
      approvedAt: row.approved_at ?? null,
    };
  });
}

export async function requestSkillApproval(input: { auth: AuthContext; key: string; name: string; description: string; instructions: string; permissions: string[]; dependencies?: string[]; version?: string }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const key = input.key.trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,60}$/.test(key)) throw new AppError("VALIDATION_ERROR", "Skill key must be 2-60 lowercase letters, numbers, underscores or hyphens.", 400);
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("agent_skills", { key });
  if (existing && ["built_in", "approved"].includes(String(existing.status))) throw new AppError("CONFLICT", "A skill with this key already exists.", 409);
  let manifest;
  try {
    manifest = validateSkillManifest({ key, name: input.name.trim(), version: input.version?.trim() || "1.0.0", description: input.description.trim(), instructions: input.instructions.trim(), permissions: input.permissions, dependencies: input.dependencies ?? [] });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("VALIDATION_ERROR", "Skill manifest is invalid.", 400);
  }
  const hash = computeManifestHash(manifest);
  if (existing) {
    if (existing.requested_by && String(existing.requested_by) !== input.auth.userId) {
      throw new AppError("CONFLICT", "A skill with this key is already pending under another requester.", 409);
    }
    if (existing.status === "rejected" && existing.requested_by && String(existing.requested_by) !== input.auth.userId) {
      throw new AppError("CONFLICT", "A skill with this key belongs to another requester.", 409);
    }
    const updated = (await store.updateRows("agent_skills", { id: existing.id }, { name: manifest.name, version: manifest.version, description: manifest.description, manifest, manifest_hash: hash, status: "pending", requested_by: input.auth.userId, rejection_reason: null }))[0] ?? existing;
    await writeSkillEvent(input.auth, String(existing.id), "requested", String(existing.key));
    return updated;
  }
  const row = await store.insertRow("agent_skills", {
    key,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    manifest,
    manifest_hash: hash,
    status: "pending",
    tier: "user_requested",
    requested_by: input.auth.userId,
    approved_by: null,
    approved_at: null,
    rejection_reason: null,
    active: true,
    metadata: {},
  });
  await writeSkillEvent(input.auth, String(row.id), "requested", key);
  await store.insertRow("notifications", { org_id: input.auth.orgId, user_id: null, audience: "admin", type: "skill_approval_required", title: "Skill pending admin approval", body: `Skill ${key} is awaiting review.`, link: "/admin/agents/skills/pending", read_at: null, metadata: { skillId: row.id, key } });
  return row;
}

async function writeSkillEvent(auth: AuthContext, skillId: string, action: string, key: string): Promise<void> {
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: `admin.skill.${action}`, targetType: "agent_skill", targetId: skillId, reason: `skill ${action}`, metadata: { key } });
}

export async function decideSkillApproval(input: { auth: AuthContext; skillId: string; decision: "approve" | "reject"; reason: string }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const store = getStore();
  const skill = await store.getOne<Record<string, unknown>>("agent_skills", { id: input.skillId });
  if (!skill) throw new AppError("NOT_FOUND", "Skill not found.", 404);
  if (skill.status !== "pending") throw new AppError("CONFLICT", "Skill is not pending approval.", 409);
  // Verify manifest integrity before approval; tampered skills can never be approved.
  const manifest = verifySkillIntegrity(skill.manifest, String(skill.manifest_hash));
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 4) throw new AppError("VALIDATION_ERROR", "A reason of at least 4 characters is required.", 400);
  if (input.decision === "approve") {
    const updated = (await store.updateRows("agent_skills", { id: input.skillId }, { status: "approved", approved_by: input.auth.userId, approved_at: nowIso(), rejection_reason: null, manifest }))[0] ?? skill;
    await auditSecurity({ actorUserId: input.auth.userId, orgId: input.auth.orgId, action: "admin.skill.approved", targetType: "agent_skill", targetId: input.skillId, reason, metadata: { key: skill.key } });
    return updated;
  }
  const updated = (await store.updateRows("agent_skills", { id: input.skillId }, { status: "rejected", rejected_by: input.auth.userId, rejection_reason: reason }))[0] ?? skill;
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.auth.orgId, action: "admin.skill.rejected", targetType: "agent_skill", targetId: input.skillId, reason, metadata: { key: skill.key } });
  return updated;
}

export async function patchAgentSkill(input: { auth: AuthContext; skillId: string; patch: { active?: boolean; name?: string; description?: string }; reason: string }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const store = getStore();
  const skill = await store.getOne<Record<string, unknown>>("agent_skills", { id: input.skillId });
  if (!skill) throw new AppError("NOT_FOUND", "Skill not found.", 404);
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 4) throw new AppError("VALIDATION_ERROR", "A reason of at least 4 characters is required.", 400);
  const update: Record<string, unknown> = {};
  if (input.patch.active !== undefined) update.active = input.patch.active;
  if (input.patch.name) update.name = input.patch.name;
  if (input.patch.description !== undefined) update.description = input.patch.description;
  const updated = (await store.updateRows("agent_skills", { id: input.skillId }, update))[0] ?? skill;
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.auth.orgId, action: "admin.skill.updated", targetType: "agent_skill", targetId: input.skillId, reason, metadata: { key: skill.key, ...update } });
  return updated;
}

// ------------------------------------------------------------ Session-scoped grants
export async function listSessionGrants(auth: AuthContext, sessionId: string): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  await assertSessionOwner(auth, sessionId);
  const store = getStore();
  const [connectorGrants, mcpGrants, skillAssignments, skills, mcpConnections] = await Promise.all([
    store.list<Record<string, unknown>>("session_connector_grants", { org_id: auth.orgId, editor_session_id: sessionId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("session_mcp_grants", { org_id: auth.orgId, editor_session_id: sessionId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("agent_skill_assignments", { org_id: auth.orgId, editor_session_id: sessionId }, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("agent_skills", { active: true }, { orderBy: "name", ascending: true, limit: 200 }),
    store.listMcpConnections(auth.orgId),
  ]);
  const now = Date.now();
  const activeConnectorIds = new Set(connectorGrants.filter((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > now).map((g) => String(g.id)));
  const activeMcpIds = new Set(mcpGrants.filter((g) => !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > now).map((g) => String(g.id)));
  return {
    connectorGrants: connectorGrants.map((g) => ({ ...g, active: activeConnectorIds.has(String(g.id)) })),
    mcpGrants: mcpGrants.map((g) => ({
      id: g.id,
      org_id: g.org_id,
      editor_session_id: g.editor_session_id,
      mcp_connection_id: g.mcp_connection_id,
      approved_scopes: g.approved_scopes,
      expires_at: g.expires_at,
      revoked_at: g.revoked_at,
      granted_by: g.granted_by,
      created_at: g.created_at,
      active: activeMcpIds.has(String(g.id)),
    })),
    skills: skills.map((skill) => {
      const assignment = [...skillAssignments].reverse().find((a) => String(a.skill_id) === String(skill.id));
      return {
        id: String(skill.id),
        key: String(skill.key),
        name: String(skill.name),
        version: String(skill.version),
        description: String(skill.description ?? ""),
        status: String(skill.status),
        tier: String(skill.tier ?? "built_in"),
        permissions: Array.isArray((skill.manifest as Record<string, unknown> | undefined)?.permissions) ? (skill.manifest as Record<string, unknown>).permissions : [],
        dependencies: Array.isArray((skill.manifest as Record<string, unknown> | undefined)?.dependencies) ? (skill.manifest as Record<string, unknown>).dependencies : [],
        enabled: assignment ? assignment.enabled !== false && !assignment.revoked_at : ["built_in", "approved"].includes(String(skill.status)),
        assignmentId: assignment?.id ?? null,
      };
    }),
    mcpConnections: mcpConnections.map((connection) => ({
      id: connection.id,
      serverLabel: connection.server_label,
      serverUrl: connection.server_url,
      isActive: connection.is_active,
      authType: connection.auth_type,
      grantStatus: mcpGrants.some((g) => String(g.mcp_connection_id) === String(connection.id) && !g.revoked_at && Date.parse(String(g.expires_at ?? 0)) > now) ? "granted" : "not_granted",
    })),
  };
}

export async function createConnectorGrant(input: { auth: AuthContext; sessionId: string; connectionId?: string | null; providerKey?: string | null; capabilities?: string[]; durationMinutes?: number }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("connector", "Connector capabilities are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.connectors", userId: auth.userId, operation: "connector:grant" });
  await assertSessionOwner(auth, input.sessionId);
  const store = getStore();
  const allConnections = await store.list<Record<string, unknown>>("user_connector_connections", { org_id: auth.orgId }, { limit: 100 });
  const connections = allConnections.filter((row) => row.user_id == null || String(row.user_id) === auth.userId);
  const connection = input.connectionId
    ? connections.find((c) => String(c.id) === input.connectionId)
    : connections.find((c) => String(c.provider_key) === input.providerKey && c.status === "connected");
  if (!connection) throw new AppError("NOT_FOUND", "No matching connector connection exists for this workspace. Connect the provider first.", 404);
  if (connection.status !== "connected") throw new AppError("CONNECTOR_AUTH_REQUIRED", "Connector connection is not active. Reconnect the provider.", 401);
  const providerKey = String(connection.provider_key);
  const actionRows = await store.list<Record<string, unknown>>("connector_actions", { provider_key: providerKey }, { limit: 100 });
  const availableActions = actionRows.map((row) => String(row.action_key));
  const capabilities = (input.capabilities && input.capabilities.length > 0 ? input.capabilities : availableActions).map((cap) => cap.trim()).filter(Boolean);
  if (capabilities.length === 0) throw new AppError("VALIDATION_ERROR", "At least one connector capability must be granted.", 400);
  const unknown = capabilities.filter((cap) => cap !== "*" && availableActions.length > 0 && !availableActions.includes(cap));
  if (unknown.length > 0) throw new AppError("VALIDATION_ERROR", `Unknown connector capabilities: ${unknown.join(", ")}.`, 400);
  const ttl = Math.max(5, Math.min(240, input.durationMinutes ?? 60));
  const expiresAt = new Date(Date.now() + ttl * 60_000).toISOString();
  const grant = await store.insertRow("session_connector_grants", {
    org_id: auth.orgId,
    editor_session_id: input.sessionId,
    connector_connection_id: connection.id,
    provider_key: providerKey,
    approved_capabilities: capabilities,
    expires_at: expiresAt,
    revoked_at: null,
    granted_by: auth.userId,
    metadata: { ttlMinutes: ttl },
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "connector.grant.created", targetType: "session_connector_grant", targetId: String(grant.id), metadata: { sessionId: input.sessionId, providerKey, capabilities } });
  await emitRuntimeEvent({ orgId: auth.orgId, eventType: "connector.grant.created", aggregateType: "session_connector_grant", aggregateId: String(grant.id), payload: { sessionId: input.sessionId, providerKey, capabilities } });
  return grant;
}

export async function revokeConnectorGrant(input: { auth: AuthContext; sessionId: string; grantId: string }): Promise<{ revoked: true }> {
  const store = getStore();
  await assertSessionOwner(input.auth, input.sessionId);
  const grant = await store.getOne<Record<string, unknown>>("session_connector_grants", { id: input.grantId, org_id: input.auth.orgId, editor_session_id: input.sessionId });
  if (!grant) throw new AppError("NOT_FOUND", "Connector grant not found.", 404);
  await store.updateRows("session_connector_grants", { id: input.grantId }, { revoked_at: nowIso() });
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.auth.orgId, action: "connector.grant.revoked", targetType: "session_connector_grant", targetId: input.grantId, metadata: { sessionId: input.sessionId, providerKey: grant.provider_key } });
  await emitRuntimeEvent({ orgId: input.auth.orgId, eventType: "connector.grant.revoked", aggregateType: "session_connector_grant", aggregateId: input.grantId, payload: { sessionId: input.sessionId } });
  return { revoked: true };
}

export async function createMcpGrant(input: { auth: AuthContext; sessionId: string; mcpConnectionId: string; approvedScopes?: string[]; durationMinutes?: number }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await assertGlobalControlEnabled("mcp", "MCP capabilities are temporarily disabled by a platform admin.");
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.mcp", userId: auth.userId, operation: "mcp:grant" });
  await assertSessionOwner(auth, input.sessionId);
  const store = getStore();
  const connection = await store.getOne<Record<string, unknown>>("mcp_connections", { id: input.mcpConnectionId, org_id: auth.orgId });
  if (!connection) throw new AppError("NOT_FOUND", "MCP connection not found in this workspace.", 404);
  if (connection.user_id && String(connection.user_id) !== auth.userId && auth.role === "member") {
    throw new AppError("NOT_FOUND", "MCP connection not found in this workspace.", 404);
  }
  if (connection.is_active === false) throw new AppError("CONFLICT", "MCP connection is not active.", 409);
  const scopes = (input.approvedScopes && input.approvedScopes.length > 0 ? input.approvedScopes : ["tools:list", "tools:call"]).map((s) => s.trim()).filter(Boolean);
  const ttl = Math.max(5, Math.min(240, input.durationMinutes ?? 60));
  const grant = await store.insertRow("session_mcp_grants", {
    org_id: auth.orgId,
    editor_session_id: input.sessionId,
    mcp_connection_id: input.mcpConnectionId,
    mcp_authorization_ref: String(connection.credential_ref ?? connection.id),
    approved_scopes: scopes,
    expires_at: new Date(Date.now() + ttl * 60_000).toISOString(),
    revoked_at: null,
    granted_by: auth.userId,
    metadata: { ttlMinutes: ttl, serverLabel: connection.server_label },
  });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "mcp.grant.created", targetType: "session_mcp_grant", targetId: String(grant.id), metadata: { sessionId: input.sessionId, mcpConnectionId: input.mcpConnectionId, scopes } });
  await emitRuntimeEvent({ orgId: auth.orgId, eventType: "mcp.grant.created", aggregateType: "session_mcp_grant", aggregateId: String(grant.id), payload: { sessionId: input.sessionId } });
  return grant;
}

export async function revokeMcpGrant(input: { auth: AuthContext; sessionId: string; grantId: string }): Promise<{ revoked: true }> {
  const store = getStore();
  await assertSessionOwner(input.auth, input.sessionId);
  const grant = await store.getOne<Record<string, unknown>>("session_mcp_grants", { id: input.grantId, org_id: input.auth.orgId, editor_session_id: input.sessionId });
  if (!grant) throw new AppError("NOT_FOUND", "MCP grant not found.", 404);
  await store.updateRows("session_mcp_grants", { id: input.grantId }, { revoked_at: nowIso() });
  await auditSecurity({ actorUserId: input.auth.userId, orgId: input.auth.orgId, action: "mcp.grant.revoked", targetType: "session_mcp_grant", targetId: input.grantId, metadata: { sessionId: input.sessionId } });
  await emitRuntimeEvent({ orgId: input.auth.orgId, eventType: "mcp.grant.revoked", aggregateType: "session_mcp_grant", aggregateId: input.grantId, payload: { sessionId: input.sessionId } });
  return { revoked: true };
}

export async function setSessionSkill(input: { auth: AuthContext; sessionId: string; skillId: string; enabled: boolean; durationMinutes?: number }): Promise<Record<string, unknown>> {
  await ensureAgentSeed();
  const { auth } = input;
  await assertRuntimeAccessAllowed(auth.orgId, auth.userId);
  await checkFeature({ orgId: auth.orgId, featureKey: "studio.editor.skills", userId: auth.userId, operation: "skill:assign" });
  await assertSessionOwner(auth, input.sessionId);
  const store = getStore();
  const skill = await store.getOne<Record<string, unknown>>("agent_skills", { id: input.skillId, active: true });
  if (!skill) throw new AppError("NOT_FOUND", "Skill not found.", 404);
  if (!["built_in", "approved"].includes(String(skill.status))) throw new AppError("FORBIDDEN", "Skill has not been approved by an administrator.", 403);
  verifySkillIntegrity(skill.manifest, String(skill.manifest_hash));
  const existing = await store.getOne<Record<string, unknown>>("agent_skill_assignments", { org_id: auth.orgId, editor_session_id: input.sessionId, skill_id: input.skillId });
  const expiresAt = new Date(Date.now() + Math.max(5, Math.min(240, input.durationMinutes ?? 60)) * 60_000).toISOString();
  const row = existing
    ? (await store.updateRows("agent_skill_assignments", { id: existing.id }, { enabled: input.enabled, expires_at: expiresAt, revoked_at: input.enabled ? null : nowIso(), assigned_by: auth.userId }))[0] ?? existing
    : await store.insertRow("agent_skill_assignments", { org_id: auth.orgId, editor_session_id: input.sessionId, skill_id: input.skillId, scope: "session", enabled: input.enabled, expires_at: expiresAt, revoked_at: input.enabled ? null : nowIso(), assigned_by: auth.userId, metadata: { key: skill.key } });
  await auditSecurity({ actorUserId: auth.userId, orgId: auth.orgId, action: "skill.assignment.updated", targetType: "agent_skill_assignment", targetId: String(row.id), metadata: { sessionId: input.sessionId, skillKey: skill.key, enabled: input.enabled } });
  return row;
}
