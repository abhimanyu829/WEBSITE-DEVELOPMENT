export type AgentTaskType =
  | "visual_only"
  | "frontend_functionality"
  | "backend_functionality"
  | "database_modification"
  | "authentication_modification"
  | "payment_modification"
  | "connector_integration"
  | "mcp_functionality"
  | "deployment_modification"
  | "security_configuration"
  | "external_infrastructure_operation"
  | "destructive_operation";

export const TASK_TYPES: AgentTaskType[] = [
  "visual_only",
  "frontend_functionality",
  "backend_functionality",
  "database_modification",
  "authentication_modification",
  "payment_modification",
  "connector_integration",
  "mcp_functionality",
  "deployment_modification",
  "security_configuration",
  "external_infrastructure_operation",
  "destructive_operation",
];

export type ApprovalLevel = 1 | 2 | 3 | 4;

export interface TaskClassification {
  taskType: AgentTaskType;
  taskTypes: AgentTaskType[];
  approvalLevel: ApprovalLevel;
  reasoning: string;
  requiresAdminApproval: boolean;
}

const LEVEL_BY_TYPE: Record<AgentTaskType, ApprovalLevel> = {
  visual_only: 1,
  frontend_functionality: 2,
  backend_functionality: 2,
  database_modification: 3,
  authentication_modification: 3,
  payment_modification: 3,
  connector_integration: 3,
  mcp_functionality: 3,
  security_configuration: 3,
  deployment_modification: 3,
  external_infrastructure_operation: 4,
  destructive_operation: 4,
};

/**
 * Deterministic task classifier. The approval level is derived here and re-read by the approval
 * engine; the agent cannot declare its own task as lower risk.
 */
export function classifyTask(prompt: string): TaskClassification {
  const text = String(prompt ?? "").toLowerCase();
  const matched: AgentTaskType[] = [];
  const add = (type: AgentTaskType) => { if (!matched.includes(type)) matched.push(type); };

  if (/(delete|drop|truncate|wipe|remove all|purge)\b.*\b(database|table|column|data|production|account|project)\b|production\s+(database|data|deletion|drop)/.test(text)) add("destructive_operation");
  if (/\b(deploy|production|vercel|cloudflare|dns|domain|release|migration\s+to\s+prod|infrastructure)\b/.test(text) && /\b(production|live|external|infra|deploy)\b/.test(text)) {
    if (/\b(production|live|external infrastructure|deploy to prod)\b/.test(text)) add("external_infrastructure_operation");
    else add("deployment_modification");
  }
  if (/\b(security|firewall|waf|cors|csp|rbac|permission|secret|encryption|ssl|tls|auth policy)\b/.test(text) && /\b(configure|change|modify|update|disable|enable|set)\b/.test(text)) add("security_configuration");
  if (/\b(stripe|razorpay|payment|checkout|billing|subscription|invoice)\b/.test(text)) add("payment_modification");
  if (/\b(auth|authentication|login|signup|sign-in|sign ?up|register|registration|password|email verification|oauth|session)\b/.test(text)) add("authentication_modification");
  if (/\b(supabase|connector|github|vercel|cloudflare|stripe|third-party|integration|oauth connect)\b/.test(text) && /\b(connect|integrat|use|sync|fetch|pull|push|create|add)\b/.test(text)) add("connector_integration");
  if (/\bmcp\b|model context protocol/.test(text)) add("mcp_functionality");
  if (/\b(database|schema|table|column|index|migration|prisma|drizzle|sql|postgres|supabase\s+table|seed)\b/.test(text)) add("database_modification");
  if (/\b(api|route|endpoint|server\s+action|backend|middleware|webhook|background\s+job|scheduled\s+task|server\s+route)\b/.test(text)) add("backend_functionality");
  if (/\b(component|page|form|button|hero|section|layout|responsive|animation|style|color|font|design|ui|frontend|landing|navbar|footer|modal)\b/.test(text)) {
    if (/\b(change|update|make|set)\b/.test(text) && /\b(color|font|spacing|padding|margin|border|radius|shadow|typography|text|layout alignment)\b/.test(text) && !/\b(form|function|api|state|validation|login|signup|checkout|database)\b/.test(text)) {
      add("visual_only");
    } else {
      add("frontend_functionality");
    }
  }
  if (matched.length === 0) add("frontend_functionality");

  const nonVisual = matched.filter((type) => type !== "visual_only");
  const primary = matched.find((type) => type !== "visual_only") ?? "visual_only";
  // If a task spans multiple categories, the highest approval level wins.
  const level = matched.reduce<ApprovalLevel>((max, type) => (LEVEL_BY_TYPE[type] > max ? LEVEL_BY_TYPE[type] : max), 1);
  const taskType: AgentTaskType = level === 1 ? "visual_only" : primary;
  const ordered = [...matched].sort((a, b) => LEVEL_BY_TYPE[b] - LEVEL_BY_TYPE[a]);
  return {
    taskType,
    taskTypes: ordered,
    approvalLevel: level,
    requiresAdminApproval: level === 4,
    reasoning: `Classified as ${ordered.join(", ")}; approval level ${level} derived from ${level === 1 ? "low-risk visual" : level === 2 ? "normal functionality" : level === 3 ? "sensitive operation" : "high-impact operation"}.`,
  };
}

export function approvalLevelForTaskType(type: AgentTaskType): ApprovalLevel {
  return LEVEL_BY_TYPE[type] ?? 2;
}

export function taskTypeAllowedByFeatures(taskTypes: AgentTaskType[], enabled: { frontend: boolean; backend: boolean; database: boolean; migrations: boolean; connectors: boolean; mcp: boolean; terminal: boolean }): { allowed: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const type of taskTypes) {
    if ((type === "visual_only" || type === "frontend_functionality") && !enabled.frontend) missing.push("studio.editor.frontend_modify");
    if ((type === "backend_functionality" || type === "authentication_modification" || type === "payment_modification") && !enabled.backend) missing.push("studio.editor.backend_modify");
    if ((type === "database_modification" || type === "destructive_operation") && !enabled.database) missing.push("studio.editor.database_modify");
    if (type === "database_modification" && !enabled.migrations) missing.push("studio.editor.migrations");
    if (type === "connector_integration" && !enabled.connectors) missing.push("studio.editor.connectors");
    if (type === "mcp_functionality" && !enabled.mcp) missing.push("studio.editor.mcp");
  }
  return { allowed: missing.length === 0, missing: Array.from(new Set(missing)) };
}
