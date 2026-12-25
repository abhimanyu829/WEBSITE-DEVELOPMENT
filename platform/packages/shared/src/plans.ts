export const PLAN_IDS = ["free", "pro", "enterprise"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const FEATURE_KEYS = [
  "project_limit",
  "ai_edits",
  "deployments",
  "mcp_access",
  "premium_models",
  "custom_domains",
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const FEATURE_LABELS: Record<FeatureKey, string> = {
  project_limit: "Active projects",
  ai_edits: "AI edits / month",
  deployments: "Deployments / month",
  mcp_access: "MCP access",
  premium_models: "Premium models",
  custom_domains: "Custom domains",
};

export type BillingOption = {
  id: "monthly" | "yearly" | "lifetime";
  label: string;
  amountInr: number;
  interval: "month" | "year" | "one_time";
  note: string;
};

export type PlanDefinition = {
  id: PlanId;
  name: string;
  eyebrow: string;
  description: string;
  amountInr: number;
  amountLabel: string;
  cadenceLabel: string;
  highlight: boolean;
  limits: Record<FeatureKey, number>;
  billingOptions: BillingOption[];
  features: string[];
};

export const PLAN_CATALOG: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    eyebrow: "Start building",
    description: "Explore the library, fork templates and ship your first AI-edited site.",
    amountInr: 0,
    amountLabel: "₹0",
    cadenceLabel: "forever",
    highlight: false,
    limits: {
      project_limit: 2,
      ai_edits: 20,
      deployments: 1,
      mcp_access: 0,
      premium_models: 0,
      custom_domains: 0,
    },
    billingOptions: [],
    features: [
      "2 active projects",
      "20 AI edits per month",
      "1 live deployment",
      "Studio Local Engine",
      "Community support",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    eyebrow: "For creators & freelancers",
    description: "Unlimited templates, premium models, MCP access and live hosting for client work.",
    amountInr: 2499,
    amountLabel: "₹2,499",
    cadenceLabel: "per month",
    highlight: true,
    limits: {
      project_limit: 20,
      ai_edits: 1000,
      deployments: 20,
      mcp_access: 1,
      premium_models: 1,
      custom_domains: 3,
    },
    billingOptions: [
      { id: "monthly", label: "Monthly", amountInr: 2499, interval: "month", note: "Billed monthly via Razorpay" },
      { id: "yearly", label: "Yearly", amountInr: 24990, interval: "year", note: "2 months free · billed yearly" },
    ],
    features: [
      "20 active projects",
      "1,000 AI edits per month",
      "20 deployments per month",
      "All admin-approved premium models",
      "MCP server access for Claude, Cursor & Codex",
      "3 custom domains",
      "Priority email support",
    ],
  },
  enterprise: {
    id: "enterprise",
    name: "Full Stack",
    eyebrow: "Lifetime · teams",
    description: "One-time lifetime access to every template, premium model and advanced hosting controls.",
    amountInr: 89990,
    amountLabel: "₹89,990",
    cadenceLabel: "one-time · lifetime",
    highlight: false,
    limits: {
      project_limit: 200,
      ai_edits: 10000,
      deployments: 200,
      mcp_access: 1,
      premium_models: 1,
      custom_domains: 50,
    },
    billingOptions: [
      { id: "lifetime", label: "Lifetime", amountInr: 89990, interval: "one_time", note: "One-time payment · lifetime access" },
    ],
    features: [
      "200 active projects",
      "10,000 AI edits per month",
      "200 deployments per month",
      "Every current and future AI model",
      "MCP server + priority rate limits",
      "50 custom domains",
      "Source export & dedicated onboarding",
    ],
  },
};

export const PLAN_LIST: PlanDefinition[] = PLAN_IDS.map((id) => PLAN_CATALOG[id]);

export function getPlan(plan: string | null | undefined): PlanDefinition {
  if (plan === "pro" || plan === "enterprise" || plan === "free") return PLAN_CATALOG[plan];
  return PLAN_CATALOG.free;
}

export function limitsForPlan(plan: string | null | undefined): Record<FeatureKey, number> {
  return getPlan(plan).limits;
}

export function isPaidPlan(plan: string): plan is "pro" | "enterprise" {
  return plan === "pro" || plan === "enterprise";
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
}
