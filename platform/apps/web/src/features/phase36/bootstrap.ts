import { getStore } from "@getlayers/db";
import { seedAgentRegistry } from "@getlayers/agent-registry";
import { seedPlatformGuardrails } from "@getlayers/prompt-library";
import { ensureExtensionSeed } from "@/features/bootstrap";

const STUDIO_FEATURES: Array<{ feature_key: string; name: string; category: string; default_enabled: boolean }> = [
  ...["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"].map((agent) => ({
    feature_key: `studio.agent.${agent}`,
    name: `Studio ${agent} agent`,
    category: "agent",
    default_enabled: true,
  })),
  { feature_key: "studio.skill.premium", name: "Premium skills", category: "premium", default_enabled: false },
  { feature_key: "studio.prompt.premium", name: "Premium prompts", category: "premium", default_enabled: false },
  { feature_key: "studio.connector.app", name: "App connectors", category: "connector", default_enabled: false },
  { feature_key: "studio.connector.chat_mcp", name: "Chat MCP connectors", category: "connector", default_enabled: false },
  { feature_key: "studio.connector.custom", name: "Custom connectors and MCP servers", category: "connector", default_enabled: false },
  { feature_key: "studio.graph.checkpoint_resume", name: "Graph checkpoint resume", category: "graph", default_enabled: false },
  { feature_key: "studio.graph.parallel_subagents", name: "Graph parallel sub-agents", category: "graph", default_enabled: false },
];

const PLAN_POLICY: Array<[string, string, boolean, number | null]> = [
  ["studio.agent.supervisor", "free", true, null], ["studio.agent.supervisor", "pro", true, null], ["studio.agent.supervisor", "enterprise", true, null],
  ["studio.agent.coding", "free", true, null], ["studio.agent.coding", "pro", true, null], ["studio.agent.coding", "enterprise", true, null],
  ["studio.agent.testing", "free", true, null], ["studio.agent.testing", "pro", true, null], ["studio.agent.testing", "enterprise", true, null],
  ["studio.agent.ui_ux", "free", true, null], ["studio.agent.ui_ux", "pro", true, null], ["studio.agent.ui_ux", "enterprise", true, null],
  ["studio.agent.documentation", "free", true, null], ["studio.agent.documentation", "pro", true, null], ["studio.agent.documentation", "enterprise", true, null],
  ["studio.agent.research", "free", true, null], ["studio.agent.research", "pro", true, null], ["studio.agent.research", "enterprise", true, null],
  ...["backend", "database", "security_review", "code_review", "devops", "refactor", "accessibility", "performance"].flatMap((agent): Array<[string, string, boolean, number | null]> => {
    const key = `studio.agent.${agent}`;
    const allowed = (plan: string) => plan === "pro" || plan === "enterprise" || (plan === "starter" && !["security_review", "devops"].includes(agent));
    return ["free", "starter", "pro", "business", "enterprise"].map((plan) => [key, plan, allowed(plan), allowed(plan) ? null : 0]);
  }),
  ["studio.skill.premium", "free", false, 0], ["studio.skill.premium", "starter", false, 0], ["studio.skill.premium", "pro", true, 10], ["studio.skill.premium", "business", true, 50], ["studio.skill.premium", "enterprise", true, null],
  ["studio.prompt.premium", "free", false, 0], ["studio.prompt.premium", "starter", false, 0], ["studio.prompt.premium", "pro", true, 10], ["studio.prompt.premium", "business", true, 50], ["studio.prompt.premium", "enterprise", true, null],
  ["studio.connector.app", "free", false, 0], ["studio.connector.app", "starter", true, 5], ["studio.connector.app", "pro", true, 15], ["studio.connector.app", "business", true, 50], ["studio.connector.app", "enterprise", true, null],
  ["studio.connector.chat_mcp", "free", false, 0], ["studio.connector.chat_mcp", "starter", false, 0], ["studio.connector.chat_mcp", "pro", true, 10], ["studio.connector.chat_mcp", "business", true, 30], ["studio.connector.chat_mcp", "enterprise", true, null],
  ["studio.connector.custom", "free", false, 0], ["studio.connector.custom", "starter", false, 0], ["studio.connector.custom", "pro", true, 2], ["studio.connector.custom", "business", true, 10], ["studio.connector.custom", "enterprise", true, null],
  ["studio.graph.checkpoint_resume", "free", false, 0], ["studio.graph.checkpoint_resume", "starter", true, 1], ["studio.graph.checkpoint_resume", "pro", true, 1], ["studio.graph.checkpoint_resume", "business", true, 1], ["studio.graph.checkpoint_resume", "enterprise", true, 1],
  ["studio.graph.parallel_subagents", "free", false, 0], ["studio.graph.parallel_subagents", "starter", false, 0], ["studio.graph.parallel_subagents", "pro", true, 1], ["studio.graph.parallel_subagents", "business", true, 1], ["studio.graph.parallel_subagents", "enterprise", true, 1],
];

const PLAN_MATRIX = [
  { plan_key: "free", display_name: "Free", alias: null, agent_access: ["supervisor", "coding", "testing", "ui_ux", "documentation", "research"], premium_skills: false, premium_prompts: false, app_connector_limit: 0, chat_connector_limit: 0, custom_connector_limit: 0, chat_connectors_enabled: false, custom_connectors_enabled: false, max_iterations_per_task: 3, max_concurrent_agents: 1, graph_checkpoint_resume: false, graph_parallel_subagents: false, active: true },
  { plan_key: "starter", display_name: "Starter", alias: null, agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "code_review", "documentation", "research", "refactor", "accessibility", "performance"], premium_skills: false, premium_prompts: false, app_connector_limit: 5, chat_connector_limit: 0, custom_connector_limit: 0, chat_connectors_enabled: false, custom_connectors_enabled: false, max_iterations_per_task: 10, max_concurrent_agents: 1, graph_checkpoint_resume: true, graph_parallel_subagents: false, active: true },
  { plan_key: "pro", display_name: "Pro", alias: null, agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"], premium_skills: true, premium_prompts: true, app_connector_limit: 15, chat_connector_limit: 10, custom_connector_limit: 2, chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: 25, max_concurrent_agents: 3, graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true },
  { plan_key: "business", display_name: "Plus (Business)", alias: "plus", agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"], premium_skills: true, premium_prompts: true, app_connector_limit: 50, chat_connector_limit: 30, custom_connector_limit: 10, chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: 50, max_concurrent_agents: 10, graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true },
  { plan_key: "enterprise", display_name: "Enterprise", alias: null, agent_access: ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"], premium_skills: true, premium_prompts: true, app_connector_limit: -1, chat_connector_limit: -1, custom_connector_limit: -1, chat_connectors_enabled: true, custom_connectors_enabled: true, max_iterations_per_task: -1, max_concurrent_agents: -1, graph_checkpoint_resume: true, graph_parallel_subagents: true, active: true },
];

const CATALOG: Array<{ key: string; name: string; category: string; kind: "app" | "chat_mcp"; authMethods: string[]; capabilities: string[]; status: "available" | "coming_soon"; requiredFeatureKey: string; minPlanKey: string | null; description: string }> = [
  { key: "stripe", name: "Stripe", category: "Payments & commerce", kind: "app", authMethods: ["api_key"], capabilities: ["read"], status: "available", requiredFeatureKey: "studio.connector.app", minPlanKey: "pro", description: "Customers, payment intents and billing operations through the connector gateway." },
  { key: "supabase", name: "Supabase", category: "Database & backend", kind: "app", authMethods: ["api_key", "oauth"], capabilities: ["read"], status: "available", requiredFeatureKey: "studio.connector.app", minPlanKey: "pro", description: "Projects and read-only table queries through the connector gateway." },
  ...["Razorpay", "Firebase", "Resend", "SendGrid", "Twilio", "WhatsApp Business", "Slack", "Discord", "Google Sheets", "Airtable", "Notion", "HubSpot"].map((name) => ({ key: name.toLowerCase().replace(/[^a-z0-9]+/g, "_"), name, category: "Other", kind: "app" as const, authMethods: ["api_key"], capabilities: ["read"], status: "coming_soon" as const, requiredFeatureKey: "studio.connector.app", minPlanKey: null, description: "Adapter not implemented in this build." })),
  ...["GitHub", "Linear", "Jira", "Figma", "Context7", "Browser tooling", "Docs servers"].map((name) => ({ key: name.toLowerCase().replace(/[^a-z0-9]+/g, "_"), name, category: "Version control & dev tools", kind: "chat_mcp" as const, authMethods: ["api_key"], capabilities: ["read"], status: "coming_soon" as const, requiredFeatureKey: "studio.connector.chat_mcp", minPlanKey: "pro", description: "Build-time MCP connector; requires an external MCP server configuration and is not connectable until configured." })),
];

type SeedGlobal = typeof globalThis & { __getlayersPhase36Seed?: Promise<void> };
const g = globalThis as SeedGlobal;

/** Idempotently seeds Phases 36-42 local/demo rows (SQL migration 3606 mirrors Supabase). */
export function ensurePhase36Seeds(): Promise<void> {
  if (g.__getlayersPhase36Seed) return g.__getlayersPhase36Seed;
  const run = (async () => {
    await ensureExtensionSeed();
    const store = getStore();
    for (const feature of STUDIO_FEATURES) {
      const existing = await store.getOne<Record<string, unknown>>("feature_definitions", { feature_key: feature.feature_key });
      if (!existing) {
        await store.insertRow("feature_definitions", {
          feature_key: feature.feature_key,
          name: feature.name,
          module: "studio",
          category: feature.category,
          default_enabled: feature.default_enabled,
          default_status: "enabled",
          active: true,
          version: 1,
          config: {},
        });
      }
    }
    for (const [feature_key, plan_key, enabled, limit_value] of PLAN_POLICY) {
      const existing = await store.getOne<Record<string, unknown>>("feature_plan_policies", { feature_key, plan_key });
      if (!existing) await store.insertRow("feature_plan_policies", { feature_key, plan_key, enabled, limit_value, config: {} });
    }
    for (const row of PLAN_MATRIX) {
      const existing = await store.getOne<Record<string, unknown>>("studio_plan_matrix", { plan_key: row.plan_key });
      if (!existing) await store.insertRow("studio_plan_matrix", { ...row, metadata: {} });
    }
    const flag = await store.getOne<Record<string, unknown>>("feature_flags", { key: "studio.graph.enabled" });
    if (!flag) {
      await store.insertRow("feature_flags", { key: "studio.graph.enabled", enabled: true, description: "Enable Phases 36-42 multi-agent graph runtime. When false, the Phase 25 pipeline remains the default." });
    }
    for (const item of CATALOG) {
      const existing = await store.getOne<Record<string, unknown>>("connector_catalog", { service_key: item.key });
      if (!existing || item.status === "available") {
        const operations = item.key === "stripe"
          ? [{ key: "list_customers", description: "List Stripe customers" }, { key: "list_payment_intents", description: "List Stripe payment intents" }]
          : item.key === "supabase"
            ? [{ key: "list_projects", description: "List Supabase projects" }, { key: "run_query", description: "Read rows from a table" }]
            : [];
        const payload = {
          name: item.name,
          category: item.category,
          kind: item.kind,
          description: item.description,
          auth_methods: item.authMethods,
          capabilities: item.capabilities,
          operations,
          docs_url: null,
          adapter_available: item.status === "available",
          status: item.status,
          required_feature_key: item.requiredFeatureKey,
          min_plan_key: item.minPlanKey,
          active: true,
          metadata: {},
        };
        if (existing) await store.updateRows("connector_catalog", { id: existing.id }, payload);
        else await store.insertRow("connector_catalog", { service_key: item.key, ...payload });
      }
    }
    if ((await store.count("mcp_registry_entries")) === 0) {
      for (const name of ["GitHub", "Linear", "Jira", "Figma", "Context7", "Browser tooling", "Docs servers"]) {
        await store.insertRow("mcp_registry_entries", {
          server_key: name.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
          name: `${name} MCP`,
          description: `${name} MCP server`,
          registry_url: null,
          status: "coming_soon",
          tools: [],
          metadata: {},
        });
      }
    }
    await seedAgentRegistry();
    await seedPlatformGuardrails();
  })().catch((error) => {
    delete g.__getlayersPhase36Seed;
    throw error;
  });
  g.__getlayersPhase36Seed = run;
  return run;
}
