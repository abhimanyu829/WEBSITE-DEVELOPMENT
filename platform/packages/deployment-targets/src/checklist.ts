export const DEPLOYMENT_TARGET_KEYS = ["remote_vm", "self_hosted"] as const;
export type DeploymentTargetKey = (typeof DEPLOYMENT_TARGET_KEYS)[number];

export const TARGET_FEATURE_KEYS: Record<DeploymentTargetKey, string> = {
  remote_vm: "deployment.target.remote_vm",
  self_hosted: "deployment.target.self_hosted",
};

export interface DeploymentTargetConfigRow {
  id?: string;
  config_key: DeploymentTargetKey | string;
  is_enabled?: boolean;
  priority?: number;
  allowed_plans?: string[];
  resource_thresholds?: Record<string, unknown>;
  updated_by?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface DeploymentChecklist {
  remoteVm: boolean;
  selfHosted: boolean;
}

export interface ChecklistItemView {
  key: DeploymentTargetKey;
  label: string;
  description: string;
  enabled: boolean;
  priority: number;
  allowedPlans: string[];
  resourceThresholds: Record<string, unknown>;
}

export function normalizeChecklist(rows: DeploymentTargetConfigRow[]): DeploymentChecklist {
  const remote = rows.find((row) => row.config_key === "remote_vm");
  const self = rows.find((row) => row.config_key === "self_hosted");
  return {
    remoteVm: remote?.is_enabled === true,
    selfHosted: self?.is_enabled === true,
  };
}

export function checklistFromFlags(flags: Partial<DeploymentChecklist>): DeploymentChecklist {
  return { remoteVm: flags.remoteVm === true, selfHosted: flags.selfHosted === true };
}

export function tickedTargets(checklist: DeploymentChecklist): DeploymentTargetKey[] {
  const out: DeploymentTargetKey[] = [];
  if (checklist.remoteVm) out.push("remote_vm");
  if (checklist.selfHosted) out.push("self_hosted");
  return out;
}

export function targetConfigFor(rows: DeploymentTargetConfigRow[], key: DeploymentTargetKey): DeploymentTargetConfigRow | null {
  return rows.find((row) => row.config_key === key) ?? null;
}

export function isPlanAllowedByConfig(config: DeploymentTargetConfigRow | null, plan: string): boolean {
  if (!config) return true;
  const allowed = Array.isArray(config.allowed_plans) ? config.allowed_plans.map(String) : [];
  return allowed.length === 0 || allowed.includes(plan);
}

export function targetPriority(rows: DeploymentTargetConfigRow[], key: DeploymentTargetKey): number {
  const row = targetConfigFor(rows, key);
  const priority = Number(row?.priority ?? 100);
  return Number.isFinite(priority) ? priority : 100;
}

export function buildChecklistItems(rows: DeploymentTargetConfigRow[]): ChecklistItemView[] {
  return DEPLOYMENT_TARGET_KEYS.map((key) => {
    const row = targetConfigFor(rows, key);
    return {
      key,
      label: key === "remote_vm" ? "Host on Remote VM-isolated Sandbox" : "Host on My Server (self-hosted pool)",
      description:
        key === "remote_vm"
          ? "E2B / Daytona / Modal / self-hosted gVisor remote sandbox adapter."
          : "Explicitly load-balanced pool of self-hosted deployment servers.",
      enabled: row?.is_enabled === true,
      priority: Number(row?.priority ?? 100),
      allowedPlans: Array.isArray(row?.allowed_plans) ? row.allowed_plans.map(String) : [],
      resourceThresholds: row?.resource_thresholds ?? {},
    };
  });
}
