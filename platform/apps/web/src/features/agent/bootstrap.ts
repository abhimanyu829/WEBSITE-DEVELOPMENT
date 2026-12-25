import { getStore } from "@getlayers/db";
import { getBuiltInSkills } from "@getlayers/skills";
import { TERMINAL_PROFILES, ALLOWED_EGRESS_DOMAINS } from "@getlayers/agent-terminal";
import { DEFAULT_RESPONSE_RULES } from "@getlayers/threat-detection";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { ensurePhase36Seeds } from "@/features/phase36/bootstrap";

const AGENT_FEATURES: Array<{ key: string; name: string; module: string; category: string }> = [
  { key: "studio.editor.access", name: "Studio editor access", module: "studio", category: "core" },
  { key: "studio.editor.visual_mode", name: "Studio visual mode", module: "studio", category: "core" },
  { key: "studio.editor.ai_agent", name: "Studio AI agent", module: "studio", category: "core" },
  { key: "studio.editor.frontend_modify", name: "Studio frontend modifications", module: "studio", category: "core" },
  { key: "studio.editor.backend_modify", name: "Studio backend modifications", module: "studio", category: "core" },
  { key: "studio.editor.database_modify", name: "Studio database modifications", module: "studio", category: "core" },
  { key: "studio.editor.migrations", name: "Studio migrations", module: "studio", category: "core" },
  { key: "studio.editor.terminal", name: "Studio agent terminal", module: "studio", category: "security" },
  { key: "studio.editor.preview", name: "Studio isolated preview", module: "studio", category: "core" },
  { key: "studio.editor.version_history", name: "Studio version history", module: "studio", category: "core" },
  { key: "studio.editor.fullstack_projects", name: "Studio full-stack projects", module: "studio", category: "core" },
  { key: "studio.editor.connectors", name: "Studio connectors", module: "studio", category: "core" },
  { key: "studio.editor.mcp", name: "Studio MCP", module: "studio", category: "core" },
  { key: "studio.editor.skills", name: "Studio skills", module: "studio", category: "core" },
  { key: "studio.editor.git_access", name: "Studio git access", module: "studio", category: "developer" },
  { key: "studio.editor.production_deploy", name: "Studio production deploy", module: "studio", category: "core" },
  { key: "studio.editor.rollback", name: "Studio rollback", module: "studio", category: "core" },
  { key: "studio.editor.advanced_tests", name: "Studio advanced tests", module: "studio", category: "core" },
  { key: "studio.editor.auto_approve_level_1", name: "Studio auto-approve low risk changes", module: "studio", category: "core" },
];

const AGENT_POLICIES: Record<string, Record<string, [boolean, number | null]>> = {
  "studio.editor.access": { free: [true, null], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.visual_mode": { free: [true, null], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.ai_agent": { free: [false, 0], starter: [true, 20], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.frontend_modify": { free: [true, null], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.backend_modify": { free: [false, 0], starter: [false, 0], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.database_modify": { free: [false, 0], starter: [false, 0], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.migrations": { free: [false, 0], starter: [false, 0], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.terminal": { free: [false, 0], starter: [false, 0], pro: [true, 120], business: [true, 300], enterprise: [true, null] },
  "studio.editor.preview": { free: [true, 1], starter: [true, 1], pro: [true, 2], business: [true, 5], enterprise: [true, null] },
  "studio.editor.version_history": { free: [true, 5], starter: [true, 20], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.fullstack_projects": { free: [false, 0], starter: [false, 0], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.connectors": { free: [false, 0], starter: [true, 10], pro: [true, 50], business: [true, 200], enterprise: [true, null] },
  "studio.editor.mcp": { free: [false, 0], starter: [true, 5], pro: [true, 20], business: [true, 100], enterprise: [true, null] },
  "studio.editor.skills": { free: [true, null], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.git_access": { free: [false, 0], starter: [false, 0], pro: [false, 0], business: [true, null], enterprise: [true, null] },
  "studio.editor.production_deploy": { free: [false, 0], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.rollback": { free: [false, 0], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.advanced_tests": { free: [false, 0], starter: [false, 0], pro: [true, null], business: [true, null], enterprise: [true, null] },
  "studio.editor.auto_approve_level_1": { free: [false, 0], starter: [true, null], pro: [true, null], business: [true, null], enterprise: [true, null] },
};

type AgentSeedGlobal = typeof globalThis & { __getlayersAgentSeed?: Promise<void> };
const g = globalThis as AgentSeedGlobal;

/** Idempotently seeds Phases 25-35 catalogs (features, profiles, skills, model routes, security rules). */
export function ensureAgentSeed(): Promise<void> {
  if (g.__getlayersAgentSeed) return g.__getlayersAgentSeed;
  const run = (async () => {
    await ensureExtensionSeed();
    const store = getStore();

    for (const feature of AGENT_FEATURES) {
      const existing = await store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: feature.key });
      if (!existing) {
        await store.insertRow("feature_definitions", {
          feature_key: feature.key,
          name: feature.name,
          module: feature.module,
          category: feature.category,
          default_enabled: true,
          default_status: "enabled",
          active: true,
          version: 1,
          config: {},
        });
      }
      const plans = AGENT_POLICIES[feature.key] ?? {};
      for (const [planKey, [enabled, limit]] of Object.entries(plans)) {
        const policy = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key: feature.key, plan_key: planKey });
        if (!policy) await store.insertRow("feature_plan_policies", { feature_key: feature.key, plan_key: planKey, enabled, limit_value: limit, config: {} });
      }
    }

    if ((await store.count("terminal_execution_profiles")) === 0) {
      for (const profile of Object.values(TERMINAL_PROFILES)) {
        await store.insertRow("terminal_execution_profiles", {
          key: profile.key,
          name: profile.name,
          description: `${profile.name} command profile`,
          allowed_executables: profile.allowedExecutables,
          allowed_operations: profile.allowedOperations,
          arg_constraints: {},
          cwd_constraint: profile.cwdConstraint,
          max_timeout_ms: profile.maxTimeoutMs,
          max_cpu_ms: profile.maxCpuMs,
          max_memory_mb: profile.maxMemoryMb,
          network_egress_allowed: profile.networkEgressAllowed,
          approval_required: profile.approvalRequired,
          priority: profile.priority,
          version: 1,
          active: true,
          metadata: {},
        });
      }
    }
    if ((await store.count("network_egress_policies")) === 0) {
      await store.insertRow("network_egress_policies", {
        key: "default",
        name: "Default sandbox egress",
        default_action: "deny",
        allowed_domains: ALLOWED_EGRESS_DOMAINS,
        denied_cidrs: ["169.254.169.254/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8"],
        max_response_bytes: 10_485_760,
        connection_timeout_ms: 10_000,
        rate_limit_per_minute: 60,
        active: true,
        metadata: {},
      });
    }
    if ((await store.count("security_response_rules")) === 0) {
      for (const rule of DEFAULT_RESPONSE_RULES) {
        await store.insertRow("security_response_rules", {
          key: rule.key,
          category: rule.category,
          min_severity: rule.minSeverity,
          min_confidence: rule.minConfidence,
          min_risk_score: rule.minRiskScore,
          action: rule.action,
          require_human: rule.requireHuman,
          priority: rule.priority,
          active: rule.active !== false,
          metadata: {},
        });
      }
    }
    const controls = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: "security.global_controls" });
    if (!controls) {
      await store.insertRow("security_policy_settings", {
        key: "security.global_controls",
        value: { agent_execution: false, terminal: false, model_provider: false, connector: false, mcp: false, egress: false, new_editor_sessions: false, project_suspension: false },
        description: "Global emergency controls (true = disabled)",
      });
    }
    const thresholds = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: "security.risk_thresholds" });
    if (!thresholds) {
      await store.insertRow("security_policy_settings", { key: "security.risk_thresholds", value: { low: 20, high: 60, critical: 85 }, description: "Risk score thresholds" });
    }
    const usageLimits = await store.getOne<Record<string, unknown>>("security_policy_settings", { key: "security.usage_limits" });
    if (!usageLimits) {
      await store.insertRow("security_policy_settings", {
        key: "security.usage_limits",
        value: { maxActiveSessionsPerUser: 5, maxConcurrentAgentsPerOrg: 10, maxPreviewSessionsPerOrg: 5, maxTerminalExecutionsPerDay: 500, maxConnectorExecutionsPerDay: 1000, maxMcpOperationsPerDay: 500, maxAgentExecutionMs: 100000, maxTerminalDurationMs: 300000, maxTokensPerTask: 32000 },
        description: "Admin-configurable runtime usage budgets (D.8/D.11) enforced before new workloads start.",
      });
    }
    const privacy = await store.getOne<Record<string, unknown>>("agent_model_privacy_policies", { key: "default" });
    if (!privacy) {
      await store.insertRow("agent_model_privacy_policies", {
        key: "default",
        name: "Default redacted minimal context",
        data_retention_policy: "none",
        training_data_usage: "prohibited",
        context_transmission_policy: "redacted_minimal",
        max_source_context_bytes: 120_000,
        secret_redaction: true,
        sensitive_file_exclusions: [".env", "secrets/"],
        self_hosted: false,
        metadata: {},
      });
    }
    for (const skill of getBuiltInSkills()) {
      const existing = await store.getOne<Record<string, unknown>>("agent_skills", { key: skill.key });
      if (!existing) {
        await store.insertRow("agent_skills", {
          key: skill.key,
          name: skill.name,
          version: skill.version,
          description: skill.description,
          manifest: {
            key: skill.key,
            name: skill.name,
            version: skill.version,
            description: skill.description,
            instructions: skill.instructions,
            permissions: skill.permissions,
            dependencies: skill.dependencies,
          },
          manifest_hash: skill.integrityHash,
          status: "built_in",
          tier: "built_in",
          active: true,
          metadata: {},
        });
      }
    }
    const models = await store.listModelConfigs(true);
    const localModel = models.find((model) => model.provider === "getlayers") ?? models.find((model) => model.is_enabled) ?? models[0];
    if (localModel) {
      const taskTypes = ["visual_only", "frontend_functionality", "backend_functionality", "database_modification", "authentication_modification", "payment_modification", "connector_integration", "mcp_functionality", "deployment_modification", "security_configuration", "external_infrastructure_operation", "destructive_operation"];
      for (const taskType of taskTypes) {
        const existing = await store.getOne<Record<string, unknown>>("agent_model_routes", { task_type: taskType });
        if (!existing) {
          await store.insertRow("agent_model_routes", {
            task_type: taskType,
            provider: localModel.provider,
            model_config_id: localModel.id,
            model_id: localModel.model_id,
            required_capabilities: taskType === "visual_only" || taskType === "frontend_functionality" ? ["coding"] : ["coding", "tool_calling"],
            fallback_provider: null,
            fallback_model_id: null,
            fallback_model_config_id: null,
            privacy_policy_id: null,
            enabled: true,
          });
        }
      }
    }
    await ensurePhase36Seeds();
  })();
  g.__getlayersAgentSeed = run;
  run.catch(() => {
    if (g.__getlayersAgentSeed === run) delete g.__getlayersAgentSeed;
  });
  return run;
}
