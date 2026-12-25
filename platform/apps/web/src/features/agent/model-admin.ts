import { getStore } from "@getlayers/db";
import { AppError, type AuthContext } from "@getlayers/shared";
import { TASK_TYPES, type AgentTaskType } from "@getlayers/agent-runtime";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { requireReason, requireSecurityPermission, auditSecurity } from "@/features/security/guard";

export async function listAgentModelRouting(): Promise<{ routes: Array<Record<string, unknown>>; models: Array<Record<string, unknown>>; privacyPolicies: Array<Record<string, unknown>> }> {
  await ensureAgentSeed();
  const store = getStore();
  const [routes, configs, privacyPolicies] = await Promise.all([
    store.list<Record<string, unknown>>("agent_model_routes", {}, { orderBy: "task_type", ascending: true, limit: 100 }),
    store.listModelConfigs(true),
    store.list<Record<string, unknown>>("agent_model_privacy_policies", {}, { limit: 50 }),
  ]);
  return {
    routes,
    models: configs.map((model) => ({ id: model.id, provider: model.provider, modelId: model.model_id, displayName: model.display_name, enabled: model.is_enabled, maxTokens: model.max_tokens_per_run, maxOutputTokens: model.max_tokens_per_run, inputPrice: model.input_price_per_mtok, outputPrice: model.output_price_per_mtok })),
    privacyPolicies,
  };
}

export async function updateAgentModelRoute(input: {
  auth: AuthContext;
  taskType: string;
  provider: string;
  modelConfigId: string;
  modelId: string;
  requiredCapabilities?: string[];
  fallbackModelConfigId?: string | null;
  fallbackProvider?: string | null;
  fallbackModelId?: string | null;
  enabled?: boolean;
  privacyPolicyId?: string | null;
  reason: string;
}): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.model.manage");
  await ensureAgentSeed();
  const reason = requireReason(input.reason, "update agent model routing");
  if (!TASK_TYPES.includes(input.taskType as AgentTaskType)) throw new AppError("VALIDATION_ERROR", `Unknown task category "${input.taskType}".`, 400);
  const store = getStore();
  const model = await store.getModelConfig(input.modelConfigId);
  if (!model) throw new AppError("NOT_FOUND", "Model configuration not found.", 404);
  if (model.provider !== input.provider || model.model_id !== input.modelId) throw new AppError("VALIDATION_ERROR", "Route provider/model must match the selected model configuration.", 400);
  if (input.fallbackModelConfigId) {
    const fallback = await store.getModelConfig(input.fallbackModelConfigId);
    if (!fallback) throw new AppError("NOT_FOUND", "Fallback model configuration not found.", 404);
    if (fallback.provider !== input.fallbackProvider || fallback.model_id !== input.fallbackModelId) throw new AppError("VALIDATION_ERROR", "Fallback provider/model must match the fallback model configuration.", 400);
  }
  const existing = await store.getOne<Record<string, unknown>>("agent_model_routes", { task_type: input.taskType });
  const payload = {
    task_type: input.taskType,
    provider: input.provider,
    model_config_id: input.modelConfigId,
    model_id: input.modelId,
    required_capabilities: input.requiredCapabilities ?? (["visual_only", "frontend_functionality"].includes(input.taskType) ? ["coding"] : ["coding", "tool_calling"]),
    fallback_provider: input.fallbackProvider ?? null,
    fallback_model_id: input.fallbackModelId ?? null,
    fallback_model_config_id: input.fallbackModelConfigId ?? null,
    privacy_policy_id: input.privacyPolicyId ?? null,
    enabled: input.enabled !== false,
    updated_by: input.auth.userId,
    updated_at: new Date().toISOString(),
  };
  const row = existing ? (await store.updateRows("agent_model_routes", { id: existing.id }, payload))[0] ?? existing : await store.insertRow("agent_model_routes", payload);
  await store.insertRow("configuration_change_events", { key: `agent_model_route:${input.taskType}`, before: existing ?? null, after: row, actor_user_id: input.auth.userId });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.agent.model_route_updated", targetType: "agent_model_route", targetId: String(row.id), reason, metadata: { taskType: input.taskType, provider: input.provider, modelId: input.modelId, fallbackModelId: input.fallbackModelId ?? null } });
  return row;
}

export async function updateAgentPrivacyPolicy(input: { auth: AuthContext; key: string; patch: Record<string, unknown>; reason: string }): Promise<Record<string, unknown>> {
  await requireSecurityPermission("agent.model.manage");
  await ensureAgentSeed();
  const reason = requireReason(input.reason, "update model privacy policy");
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("agent_model_privacy_policies", { key: input.key });
  if (!existing) throw new AppError("NOT_FOUND", "Privacy policy not found.", 404);
  const allowed: Record<string, unknown> = {};
  for (const field of ["name", "data_retention_policy", "training_data_usage", "regional_processing", "dpa_reference", "context_transmission_policy", "max_source_context_bytes", "secret_redaction", "self_hosted"]) {
    if (input.patch[field] !== undefined) allowed[field] = input.patch[field];
  }
  const updated = (await store.updateRows("agent_model_privacy_policies", { id: existing.id }, allowed))[0] ?? existing;
  await store.insertRow("configuration_change_events", { key: `agent_privacy_policy:${input.key}`, before: existing, after: updated, actor_user_id: input.auth.userId });
  await auditSecurity({ actorUserId: input.auth.userId, action: "admin.agent.privacy_policy_updated", targetType: "agent_model_privacy_policy", targetId: String(existing.id), reason, metadata: { key: input.key } });
  return updated;
}
