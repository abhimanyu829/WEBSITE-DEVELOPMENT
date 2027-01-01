import { z } from "zod";
import { parseEnv } from "@getlayers/config/env";
import { rawEnv } from "@getlayers/shared/env";

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
};

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.string().url().optional());
const optionalBoolFlag = z.preprocess(
  (value) => {
    const normalized = emptyToUndefined(value);
    if (typeof normalized !== "string") return normalized;
    const lower = normalized.toLowerCase();
    if (["true", "1", "yes", "on"].includes(lower)) return true;
    if (["false", "0", "no", "off"].includes(lower)) return false;
    return undefined;
  },
  z.boolean().optional(),
);

const webEnvSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(["development", "test", "production"]).default("development")),
    ALLOW_DEMO_MODE: optionalBoolFlag,
    NEXT_PUBLIC_APP_URL: z.preprocess(emptyToUndefined, z.string().url().default("http://localhost:3000")),

    // Clerk
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: optionalString,
    CLERK_SECRET_KEY: optionalString,
    CLERK_WEBHOOK_SIGNING_SECRET: optionalString,
    ADMIN_EMAIL_ALLOWLIST: optionalString,
    PLATFORM_ADMIN_EMAILS: optionalString,
    PLATFORM_ELEVATED_ADMIN_EMAILS: optionalString,

    // Supabase Postgres
    SUPABASE_URL: optionalUrl,
    NEXT_PUBLIC_SUPABASE_URL: optionalUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: optionalString,

    // Razorpay
    RAZORPAY_KEY_ID: optionalString,
    RAZORPAY_KEY_SECRET: optionalString,
    RAZORPAY_WEBHOOK_SECRET: optionalString,
    RAZORPAY_PLAN_PRO_MONTHLY: optionalString,
    RAZORPAY_PLAN_PRO_YEARLY: optionalString,

    // MCP / tokens
    MCP_INTERNAL_SECRET: optionalString,
    MCP_PUBLIC_URL: optionalUrl,
    NEXT_PUBLIC_MCP_URL: optionalUrl,
    MCP_OAUTH_AUDIENCE: optionalString,
    PREVIEW_TOKEN_SECRET: optionalString,
    CRON_SECRET: optionalString,

    // Rate limiting
    UPSTASH_REDIS_REST_URL: optionalUrl,
    UPSTASH_REDIS_REST_TOKEN: optionalString,
    REDIS_URL: optionalUrl,

    // Deployment / domains / sandbox
    DEFAULT_DEPLOY_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["local", "vercel"]).default("local")),
    CUSTOM_DOMAIN_CNAME_TARGET: z.preprocess(emptyToUndefined, z.string().default("sites.abhihideveloper.local")),

    // Phases 14-24 extension integrations (all optional in demo; required for live provider operations)
    CONNECTOR_VAULT_KEY: optionalString,
    CONNECTOR_VAULT_KEY_ID: optionalString,
    CONNECTOR_GITHUB_CLIENT_ID: optionalString,
    CONNECTOR_GITHUB_CLIENT_SECRET: optionalString,
    CONNECTOR_VERCEL_CLIENT_ID: optionalString,
    CONNECTOR_VERCEL_CLIENT_SECRET: optionalString,
    CONNECTOR_SUPABASE_CLIENT_ID: optionalString,
    CONNECTOR_SUPABASE_CLIENT_SECRET: optionalString,
    CONNECTOR_CLOUDFLARE_CLIENT_ID: optionalString,
    CONNECTOR_CLOUDFLARE_CLIENT_SECRET: optionalString,
    CLOUDFLARE_API_TOKEN: optionalString,
    CLOUDFLARE_ACCOUNT_ID: optionalString,
    GITHUB_WEBHOOK_SECRET: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    NAMECHEAP_API_USER: optionalString,
    NAMECHEAP_API_KEY: optionalString,
    NAMECHEAP_USERNAME: optionalString,
    NAMECHEAP_CLIENT_IP: optionalString,
    NAMECHEAP_SANDBOX: optionalString,
    PORKBUN_API_KEY: optionalString,
    PORKBUN_SECRET_API_KEY: optionalString,
    ACME_DIRECTORY_URL: optionalUrl,
    ACME_CONTACT_EMAIL: optionalString,
    DEFAULT_HOSTING_PROVIDER: optionalString,

    // Phases 25-35 AI development runtime / terminal / preview / security ops (fail closed when unset)
    AGENT_TERMINAL_RUNNER_URL: optionalUrl,
    AGENT_TERMINAL_RUNNER_TOKEN: optionalString,
    AGENT_TERMINAL_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(600_000).optional()),
    PREVIEW_STREAM_PROVIDER_URL: optionalUrl,
    PREVIEW_STREAM_PROVIDER_TOKEN: optionalString,
    PREVIEW_STREAM_TTL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(60).max(7200).optional()),
    SECURITY_ALERT_WEBHOOK_URL: optionalUrl,
    SECURITY_ALERT_WEBHOOK_TOKEN: optionalString,
    SECURITY_ALERT_RECIPIENTS: optionalString,
    SECURITY_PRIMARY_EMAIL: optionalString,
    SECURITY_ADMIN_EMAILS: optionalString,
    AGENT_TASK_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(5000).max(600_000).optional()),
    AGENT_MODEL_PROVIDER_URL: optionalUrl,
    AGENT_MODEL_PROVIDER_TOKEN: optionalString,
    AGENT_MODEL_PROVIDER_NAME: optionalString,
    AGENT_MODEL_PROVIDER_MODEL: optionalString,
    AGENT_MODEL_MAX_OUTPUT_TOKENS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(256).max(32000).optional()),

    // Secure Billing Profile Gate + invoices transactional email (optional; simulated in demo)
    BILLING_EMAIL_WEBHOOK_URL: optionalUrl,
    BILLING_EMAIL_WEBHOOK_TOKEN: optionalString,
    BILLING_EMAIL_FROM: optionalString,

    // Studio sandbox auto-recovery (Phases 45-52; default true)
    STUDIO_SANDBOX_AUTORECOVERY: optionalBoolFlag,

    // Phases 53-60 Python Studio engine (primary when both URL and secret are set; TS bridge fallback otherwise)
    STUDIO_ENGINE_URL: optionalUrl,
    STUDIO_ENGINE_JWT_SECRET: optionalString,
    STUDIO_ENGINE_REQUEST_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(600_000).optional()),
    STUDIO_ENGINE_STREAM_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(5000).max(900_000).optional()),

    // Gate 2 Pro Editor (DeerFlow) handoff + internal S2S control plane
    GATE2_ENABLED: optionalBoolFlag,
    GATE2_KILL_SWITCH: optionalBoolFlag,
    GATE2_HANDOFF_JWT_SECRET: optionalString,
    GATE2_HANDOFF_JWT_SECRET_PREVIOUS: optionalString,
    GATE2_S2S_HMAC_SECRET: optionalString,
    GATE2_S2S_HMAC_SECRET_PREVIOUS: optionalString,
    GATE2_EDITOR_URL: optionalUrl,
    GATE2_SITE_URL: optionalUrl,
    GATE2_INTERNAL_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(500).max(30_000).optional()),
    GATE2_SESSION_TTL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(300).max(7200).optional()),
    GATE2_DAILY_REQUESTS_PER_USER: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100_000).optional()),
    GATE2_DAILY_TOKENS_PER_USER: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(100_000_000).optional()),

    // Observability
    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(["debug", "info", "warn", "error"]).default("info")),
    SERVICE_NAME: z.preprocess(emptyToUndefined, z.string().default("getlayers-web")),
    SENTRY_DSN: optionalUrl,
    NEXT_PUBLIC_SENTRY_DSN: optionalUrl,
    SENTRY_ENVIRONMENT: optionalString,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: optionalString,
    SENTRY_RELEASE: optionalString,
    SENTRY_ORG: optionalString,
    SENTRY_PROJECT: optionalString,
    GIT_SHA: optionalString,
    VERCEL_GIT_COMMIT_SHA: optionalString,
  })
  .superRefine((value, ctx) => {
    const demoAllowed = value.ALLOW_DEMO_MODE ?? (value.NODE_ENV === "development" || value.NODE_ENV === "test");
    if (demoAllowed) return;
    const required: Array<[keyof typeof value, string]> = [
      ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "required outside demo mode"],
      ["CLERK_SECRET_KEY", "required outside demo mode"],
      ["CLERK_WEBHOOK_SIGNING_SECRET", "required outside demo mode"],
      ["SUPABASE_URL", "required outside demo mode"],
      ["SUPABASE_SERVICE_ROLE_KEY", "required outside demo mode"],
      ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "required outside demo mode (RLS-bound storage signed URLs)"],
      ["RAZORPAY_KEY_ID", "required outside demo mode"],
      ["RAZORPAY_KEY_SECRET", "required outside demo mode"],
      ["RAZORPAY_WEBHOOK_SECRET", "required outside demo mode"],
      ["MCP_INTERNAL_SECRET", "required outside demo mode"],
      ["PREVIEW_TOKEN_SECRET", "required outside demo mode"],
      ["CRON_SECRET", "required outside demo mode"],
    ];
    for (const [key, message] of required) {
      if (!value[key]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
    }
    if (!value.UPSTASH_REDIS_REST_URL) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["UPSTASH_REDIS_REST_URL"], message: "required outside demo mode (distributed rate limiting)" });
    }
    if (!value.UPSTASH_REDIS_REST_TOKEN) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["UPSTASH_REDIS_REST_TOKEN"], message: "required outside demo mode (distributed rate limiting)" });
    }
  })
  .transform((value) => {
    const isDemoMode = value.ALLOW_DEMO_MODE ?? (value.NODE_ENV === "development" || value.NODE_ENV === "test");
    const supabaseUrl = value.SUPABASE_URL ?? value.NEXT_PUBLIC_SUPABASE_URL;
    return {
      nodeEnv: value.NODE_ENV,
      isDemoMode,
      isStrictProduction: value.NODE_ENV === "production" && !isDemoMode,
      appUrl: value.NEXT_PUBLIC_APP_URL.replace(/\/$/, ""),
      clerkPublishableKey: value.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      clerkSecretKey: value.CLERK_SECRET_KEY,
      clerkWebhookSigningSecret: value.CLERK_WEBHOOK_SIGNING_SECRET,
      platformAdminEmails: (value.PLATFORM_ADMIN_EMAILS ?? "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
      platformElevatedAdminEmails: (value.PLATFORM_ELEVATED_ADMIN_EMAILS ?? "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
      supabaseUrl,
      supabaseServiceRoleKey: value.SUPABASE_SERVICE_ROLE_KEY,
      supabaseAnonKey: value.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      razorpayKeyId: value.RAZORPAY_KEY_ID,
      razorpayKeySecret: value.RAZORPAY_KEY_SECRET,
      razorpayWebhookSecret: value.RAZORPAY_WEBHOOK_SECRET,
      razorpayPlanProMonthly: value.RAZORPAY_PLAN_PRO_MONTHLY,
      razorpayPlanProYearly: value.RAZORPAY_PLAN_PRO_YEARLY,
      mcpInternalSecret: value.MCP_INTERNAL_SECRET,
      mcpPublicUrl: (
        value.MCP_PUBLIC_URL ??
        value.NEXT_PUBLIC_MCP_URL ??
        (value.NODE_ENV === "production" ? "https://mcp.abhibhideveloper.tech/mcp" : "http://localhost:3001/mcp")
      ).replace(/\/$/, ""),
      mcpOauthAudience: value.MCP_OAUTH_AUDIENCE,
      previewTokenSecret: value.PREVIEW_TOKEN_SECRET,
      cronSecret: value.CRON_SECRET,
      upstashRedisRestUrl: value.UPSTASH_REDIS_REST_URL,
      upstashRedisRestToken: value.UPSTASH_REDIS_REST_TOKEN,
      defaultDeployProvider: value.DEFAULT_DEPLOY_PROVIDER,
      customDomainCnameTarget: value.CUSTOM_DOMAIN_CNAME_TARGET,
      connectorVaultKey: value.CONNECTOR_VAULT_KEY,
      connectorVaultKeyId: value.CONNECTOR_VAULT_KEY_ID,
      cloudflareApiToken: value.CLOUDFLARE_API_TOKEN,
      cloudflareAccountId: value.CLOUDFLARE_ACCOUNT_ID,
      acmeDirectoryUrl: value.ACME_DIRECTORY_URL ?? "https://acme-v02.api.letsencrypt.org/directory",
      acmeContactEmail: value.ACME_CONTACT_EMAIL,
      defaultHostingProvider: value.DEFAULT_HOSTING_PROVIDER ?? "local",
      agentTerminalRunnerUrl: value.AGENT_TERMINAL_RUNNER_URL,
      agentTerminalRunnerToken: value.AGENT_TERMINAL_RUNNER_TOKEN,
      agentTerminalTimeoutMs: value.AGENT_TERMINAL_TIMEOUT_MS ?? 120_000,
      previewStreamProviderUrl: value.PREVIEW_STREAM_PROVIDER_URL,
      previewStreamProviderToken: value.PREVIEW_STREAM_PROVIDER_TOKEN,
      previewStreamTtlSeconds: value.PREVIEW_STREAM_TTL_SECONDS ?? 1800,
      agentTaskTimeoutMs: value.AGENT_TASK_TIMEOUT_MS ?? 100_000,
      securityAlertWebhookUrl: value.SECURITY_ALERT_WEBHOOK_URL,
      securityAlertWebhookToken: value.SECURITY_ALERT_WEBHOOK_TOKEN,
      securityAlertRecipients: (value.SECURITY_ALERT_RECIPIENTS ?? "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
      securityPrimaryEmail: value.SECURITY_PRIMARY_EMAIL,
      securityAdminEmails: (value.SECURITY_ADMIN_EMAILS ?? "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
      agentModelProviderUrl: value.AGENT_MODEL_PROVIDER_URL,
      agentModelProviderToken: value.AGENT_MODEL_PROVIDER_TOKEN,
      agentModelProviderName: value.AGENT_MODEL_PROVIDER_NAME ?? "openai-compatible",
      agentModelProviderModel: value.AGENT_MODEL_PROVIDER_MODEL,
      agentModelMaxOutputTokens: value.AGENT_MODEL_MAX_OUTPUT_TOKENS ?? 4000,
      billingEmailWebhookUrl: value.BILLING_EMAIL_WEBHOOK_URL,
      billingEmailWebhookToken: value.BILLING_EMAIL_WEBHOOK_TOKEN,
      billingEmailFrom: value.BILLING_EMAIL_FROM,
      studioSandboxAutorecovery: value.STUDIO_SANDBOX_AUTORECOVERY,
      studioEngineUrl: value.STUDIO_ENGINE_URL,
      studioEngineJwtSecret: value.STUDIO_ENGINE_JWT_SECRET,
      studioEngineRequestTimeoutMs: value.STUDIO_ENGINE_REQUEST_TIMEOUT_MS ?? 60_000,
      studioEngineStreamTimeoutMs: value.STUDIO_ENGINE_STREAM_TIMEOUT_MS ?? 300_000,
      gate2Enabled: value.GATE2_ENABLED,
      gate2KillSwitch: value.GATE2_KILL_SWITCH,
      gate2HandoffJwtSecret: value.GATE2_HANDOFF_JWT_SECRET,
      gate2HandoffJwtSecretPrevious: value.GATE2_HANDOFF_JWT_SECRET_PREVIOUS,
      gate2S2sHmacSecret: value.GATE2_S2S_HMAC_SECRET,
      gate2S2sHmacSecretPrevious: value.GATE2_S2S_HMAC_SECRET_PREVIOUS,
      gate2EditorUrl: (value.GATE2_EDITOR_URL ?? "https://editor.abhibhideveloper.tech").replace(/\/$/, ""),
      gate2SiteUrl: (value.GATE2_SITE_URL ?? "https://abhibhiwebservices.abhibhideveloper.tech").replace(/\/$/, ""),
      gate2InternalTimeoutMs: value.GATE2_INTERNAL_TIMEOUT_MS ?? 5_000,
      gate2SessionTtlSeconds: value.GATE2_SESSION_TTL_SECONDS ?? 7_200,
      gate2DailyRequestsPerUser: value.GATE2_DAILY_REQUESTS_PER_USER ?? 250,
      gate2DailyTokensPerUser: value.GATE2_DAILY_TOKENS_PER_USER ?? 500_000,
      logLevel: value.LOG_LEVEL,
      serviceName: value.SERVICE_NAME,
      sentryDsn: value.SENTRY_DSN,
      sentryEnvironment: value.SENTRY_ENVIRONMENT ?? value.NODE_ENV,
      sentryRelease: value.SENTRY_RELEASE ?? value.GIT_SHA ?? value.VERCEL_GIT_COMMIT_SHA ?? "dev",
      gitSha: value.VERCEL_GIT_COMMIT_SHA ?? value.GIT_SHA ?? "dev",
    };
  });

export type WebEnv = z.infer<typeof webEnvSchema>;

export function parseWebEnv(source: Record<string, string | undefined> = rawEnv()): WebEnv {
  return parseEnv(webEnvSchema, "web", source);
}

export const env: WebEnv = parseWebEnv();

export function isClerkEnvConfigured(): boolean {
  return Boolean(env.clerkPublishableKey && env.clerkSecretKey);
}

export function isSupabaseEnvConfigured(): boolean {
  return Boolean(env.supabaseUrl && env.supabaseServiceRoleKey);
}
