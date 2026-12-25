import { readEnv } from "@getlayers/shared/env";
import { ConnectorError } from "./errors";

export { ConnectorError };

export type ConnectorCategory =
  | "Database & backend"
  | "Cloud & storage"
  | "Hosting & deployment"
  | "Version control & dev tools"
  | "Communication"
  | "Payments & commerce"
  | "CRM & productivity"
  | "Analytics & monitoring";

export interface ConnectorProviderMetadata {
  key: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  authMethods: Array<"oauth" | "api_key">;
  capabilities: string[];
  requiredScopes: string[];
  planAvailability: string[];
  /** active only when an adapter implements real auth + testConnection + at least one real operation. */
  status: "active" | "coming_soon" | "beta" | "maintenance" | "disabled";
  docsUrl: string;
}

export interface ConnectorCredentials {
  accessToken?: string;
  apiKey?: string;
  refreshToken?: string;
  extra?: Record<string, string>;
}

export interface ConnectorActionInput {
  action: string;
  input: Record<string, unknown>;
  credentials: ConnectorCredentials;
  fetchImpl?: typeof fetch;
}

export interface ConnectorActionResult {
  ok: true;
  data: unknown;
  summary: string;
}

export interface ConnectorAdapter {
  readonly metadata: ConnectorProviderMetadata;
  authMethods: ConnectorProviderMetadata["authMethods"];
  capabilities: string[];
  actions: string[];
  testConnection(credentials: ConnectorCredentials, fetchImpl?: typeof fetch): Promise<{ ok: boolean; account?: string; email?: string; detail: string }>;
  executeAction(input: ConnectorActionInput): Promise<ConnectorActionResult>;
}

export const ACTIVE_CONNECTOR_KEYS = ["supabase", "github", "vercel", "stripe", "cloudflare"] as const;

function requireFetch(fetchImpl?: typeof fetch): typeof fetch {
  const fn = fetchImpl ?? globalThis.fetch;
  if (!fn) throw new ConnectorError("CONNECTOR_NOT_CONFIGURED", "No fetch implementation is available.", 503);
  return fn;
}

async function providerJson(response: Response, label: string): Promise<unknown> {
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text.slice(0, 300);
  }
  if (!response.ok) {
    const status = response.status === 429 ? 429 : 502;
    throw new ConnectorError(
      response.status === 429 ? "RATE_LIMITED" : "PROVIDER_ERROR",
      `${label} returned HTTP ${response.status}.`,
      status,
      { providerStatus: response.status, body: parsed },
    );
  }
  return parsed;
}

function tokenOf(credentials: ConnectorCredentials): string {
  const token = credentials.accessToken ?? credentials.apiKey;
  if (!token) throw new ConnectorError("CONNECTOR_AUTH_REQUIRED", "The connection has no credential. Reconnect this integration.", 401);
  return token;
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ConnectorError("VALIDATION_ERROR", `Missing required input "${key}".`, 400);
  }
  return value.trim();
}

function optionalStringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function connectorMeta(key: string, name: string, category: ConnectorCategory, description: string, authMethods: ConnectorProviderMetadata["authMethods"], capabilities: string[], requiredScopes: string[]): ConnectorProviderMetadata {
  return {
    key,
    name,
    category,
    description,
    authMethods,
    capabilities,
    requiredScopes,
    planAvailability: ["starter", "pro", "business", "enterprise"],
    status: "active",
    docsUrl: `https://docs.getlayers.local/connectors/${key}`,
  };
}

export const githubAdapter: ConnectorAdapter = {
  metadata: connectorMeta("github", "GitHub", "Version control & dev tools", "Repositories, commits, pull requests and Actions.", ["oauth", "api_key"], ["read", "write", "deploy"], ["repo:read", "user:read"]),
  authMethods: ["oauth", "api_key"],
  capabilities: ["read", "deploy"],
  actions: ["list_repos", "get_repo", "list_commits"],
  async testConnection(credentials, fetchImpl) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const data = (await providerJson(
      await f("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "getlayers-connector" }, signal: AbortSignal.timeout(15_000) }),
      "GitHub",
    )) as Record<string, unknown>;
    return { ok: true, account: String(data.login ?? ""), ...(typeof data.email === "string" ? { email: data.email } : {}), detail: "GitHub token verified." };
  },
  async executeAction({ action, input, credentials, fetchImpl }) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "getlayers-connector" };
    if (action === "list_repos") {
      const data = (await providerJson(await f("https://api.github.com/user/repos?per_page=50&sort=updated", { headers, signal: AbortSignal.timeout(20_000) }), "GitHub")) as Array<Record<string, unknown>>;
      return { ok: true, data: data.map((r) => ({ id: r.id, name: r.name, full_name: r.full_name, private: r.private, url: r.html_url, default_branch: r.default_branch })), summary: `Listed ${data.length} repositories.` };
    }
    if (action === "get_repo") {
      const repo = stringField(input, "repo");
      const data = (await providerJson(await f(`https://api.github.com/repos/${encodeURIComponent(repo)}`, { headers, signal: AbortSignal.timeout(20_000) }), "GitHub")) as Record<string, unknown>;
      return { ok: true, data, summary: `Read repository ${repo}.` };
    }
    if (action === "list_commits") {
      const repo = stringField(input, "repo");
      const data = (await providerJson(await f(`https://api.github.com/repos/${encodeURIComponent(repo)}/commits?per_page=20`, { headers, signal: AbortSignal.timeout(20_000) }), "GitHub")) as Array<Record<string, unknown>>;
      return { ok: true, data: data.map((c) => ({ sha: c.sha, message: (c.commit as Record<string, unknown> | undefined)?.message })), summary: `Listed ${data.length} commits.` };
    }
    throw new ConnectorError("VALIDATION_ERROR", `GitHub action "${action}" is not supported.`, 400);
  },
};

export const vercelAdapter: ConnectorAdapter = {
  metadata: connectorMeta("vercel", "Vercel", "Hosting & deployment", "Deploy static and Next.js projects to your Vercel account.", ["oauth", "api_key"], ["read", "write", "deploy"], ["projects:read", "deployments:write"]),
  authMethods: ["oauth", "api_key"],
  capabilities: ["read", "deploy"],
  actions: ["list_projects", "create_deployment"],
  async testConnection(credentials, fetchImpl) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const data = (await providerJson(await f("https://api.vercel.com/v2/user", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }), "Vercel")) as Record<string, unknown>;
    const user = (data.user ?? data) as Record<string, unknown>;
    return { ok: true, account: String(user.username ?? user.id ?? ""), ...(typeof user.email === "string" ? { email: user.email } : {}), detail: "Vercel token verified." };
  },
  async executeAction({ action, input, credentials, fetchImpl }) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    if (action === "list_projects") {
      const data = (await providerJson(await f("https://api.vercel.com/v9/projects?limit=50", { headers, signal: AbortSignal.timeout(20_000) }), "Vercel")) as { projects?: Array<Record<string, unknown>> };
      const projects = data.projects ?? [];
      return { ok: true, data: projects.map((p) => ({ id: p.id, name: p.name, framework: p.framework })), summary: `Listed ${projects.length} projects.` };
    }
    if (action === "create_deployment") {
      const name = stringField(input, "name");
      const filesRaw = input.files;
      if (!Array.isArray(filesRaw) || filesRaw.length === 0) throw new ConnectorError("VALIDATION_ERROR", "create_deployment requires a non-empty files array.", 400);
      const files = filesRaw.slice(0, 100).map((file) => {
        const row = file as Record<string, unknown>;
        return { file: String(row.path ?? "index.html"), data: String(row.content ?? ""), encoding: "utf-8" };
      });
      const data = await providerJson(
        await f("https://api.vercel.com/v13/deployments?skipAutoDetectionConfirmation=1", {
          method: "POST",
          headers,
          body: JSON.stringify({ name, files, target: "production", projectSettings: { framework: null } }),
          signal: AbortSignal.timeout(30_000),
        }),
        "Vercel",
      );
      return { ok: true, data, summary: `Triggered Vercel deployment for ${name}.` };
    }
    throw new ConnectorError("VALIDATION_ERROR", `Vercel action "${action}" is not supported.`, 400);
  },
};

export const stripeAdapter: ConnectorAdapter = {
  metadata: connectorMeta("stripe", "Stripe", "Payments & commerce", "Products, prices, payment intents and webhooks.", ["api_key"], ["read", "write"], ["charges:read", "customers:read"]),
  authMethods: ["api_key"],
  capabilities: ["read"],
  actions: ["list_customers", "list_payment_intents"],
  async testConnection(credentials, fetchImpl) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const data = (await providerJson(await f("https://api.stripe.com/v1/account", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }), "Stripe")) as Record<string, unknown>;
    return { ok: true, account: String(data.id ?? ""), ...(typeof data.email === "string" ? { email: data.email } : {}), detail: "Stripe key verified." };
  },
  async executeAction({ action, credentials, fetchImpl }) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const headers = { Authorization: `Bearer ${token}` };
    if (action === "list_customers") {
      const data = (await providerJson(await f("https://api.stripe.com/v1/customers?limit=20", { headers, signal: AbortSignal.timeout(20_000) }), "Stripe")) as { data?: unknown[] };
      return { ok: true, data: data.data ?? [], summary: `Listed ${(data.data ?? []).length} Stripe customers.` };
    }
    if (action === "list_payment_intents") {
      const data = (await providerJson(await f("https://api.stripe.com/v1/payment_intents?limit=20", { headers, signal: AbortSignal.timeout(20_000) }), "Stripe")) as { data?: unknown[] };
      return { ok: true, data: data.data ?? [], summary: `Listed ${(data.data ?? []).length} payment intents.` };
    }
    throw new ConnectorError("VALIDATION_ERROR", `Stripe action "${action}" is not supported.`, 400);
  },
};

export const cloudflareAdapter: ConnectorAdapter = {
  metadata: connectorMeta("cloudflare", "Cloudflare", "Cloud & storage", "Zones, DNS records, cache purge, WAF and analytics.", ["api_key"], ["read", "write", "deploy"], ["zone:read", "dns:edit", "cache:purge"]),
  authMethods: ["api_key"],
  capabilities: ["read", "write", "deploy"],
  actions: ["list_zones", "list_dns_records", "purge_cache"],
  async testConnection(credentials, fetchImpl) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const data = (await providerJson(await f("https://api.cloudflare.com/client/v4/user/tokens/verify", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }), "Cloudflare")) as { success?: boolean; result?: { id?: string; status?: string } };
    if (!data.success) throw new ConnectorError("CONNECTOR_AUTH_REQUIRED", "Cloudflare token verification failed.", 401);
    return { ok: true, account: String(data.result?.id ?? ""), detail: `Cloudflare token ${data.result?.status ?? "active"}.` };
  },
  async executeAction({ action, input, credentials, fetchImpl }) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    if (action === "list_zones") {
      const data = (await providerJson(await f("https://api.cloudflare.com/client/v4/zones?per_page=50", { headers, signal: AbortSignal.timeout(20_000) }), "Cloudflare")) as { result?: Array<Record<string, unknown>> };
      const zones = data.result ?? [];
      return { ok: true, data: zones.map((z) => ({ id: z.id, name: z.name, status: z.status })), summary: `Listed ${zones.length} zones.` };
    }
    const zoneId = stringField(input, "zoneId");
    if (action === "list_dns_records") {
      const data = (await providerJson(await f(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=100`, { headers, signal: AbortSignal.timeout(20_000) }), "Cloudflare")) as { result?: unknown[] };
      return { ok: true, data: data.result ?? [], summary: `Listed DNS records for zone ${zoneId}.` };
    }
    if (action === "purge_cache") {
      const data = await providerJson(
        await f(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/purge_cache`, {
          method: "POST",
          headers,
          body: JSON.stringify({ purge_everything: true }),
          signal: AbortSignal.timeout(20_000),
        }),
        "Cloudflare",
      );
      return { ok: true, data, summary: `Purged cache for zone ${zoneId}.` };
    }
    throw new ConnectorError("VALIDATION_ERROR", `Cloudflare action "${action}" is not supported.`, 400);
  },
};

export const supabaseAdapter: ConnectorAdapter = {
  metadata: connectorMeta("supabase", "Supabase", "Database & backend", "Postgres, auth, storage and edge functions.", ["oauth", "api_key"], ["read", "write", "deploy"], ["projects:read", "database:read"]),
  authMethods: ["oauth", "api_key"],
  capabilities: ["read", "write"],
  actions: ["list_projects", "run_query"],
  async testConnection(credentials, fetchImpl) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    const data = (await providerJson(await f("https://api.supabase.com/v1/projects", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }), "Supabase")) as Array<Record<string, unknown>>;
    return { ok: true, account: `projects:${Array.isArray(data) ? data.length : 0}`, detail: "Supabase personal access token verified." };
  },
  async executeAction({ action, input, credentials, fetchImpl }) {
    const f = requireFetch(fetchImpl);
    const token = tokenOf(credentials);
    if (action === "list_projects") {
      const data = (await providerJson(await f("https://api.supabase.com/v1/projects", { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) }), "Supabase")) as Array<Record<string, unknown>>;
      return { ok: true, data: data.map((p) => ({ id: p.id, name: p.name, region: p.region, status: p.status })), summary: `Listed ${data.length} Supabase projects.` };
    }
    if (action === "run_query") {
      // Destination host is bound to the stored connection record, never
      // chosen per call by action input (prevents token exfiltration to an
      // attacker-owned *.supabase.co project).
      const boundRaw = credentials.extra?.projectUrl ?? credentials.extra?.supabaseProjectUrl ?? "";
      if (!boundRaw) {
        throw new ConnectorError("CONNECTOR_AUTH_REQUIRED", "Reconnect Supabase with extra.projectUrl set to your project URL before running queries.", 401);
      }
      const bound = boundRaw.trim().replace(/\/$/, "");
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(bound)) {
        throw new ConnectorError("VALIDATION_ERROR", "Bound projectUrl must be an https://<ref>.supabase.co URL.", 400);
      }
      const requested = optionalStringField(input, "projectUrl");
      if (requested) {
        const normalized = requested.replace(/\/$/, "");
        if (normalized.toLowerCase() !== bound.toLowerCase()) {
          throw new ConnectorError("VALIDATION_ERROR", "projectUrl does not match the project bound to this connection.", 400);
        }
      }
      const projectUrl = bound;
      const table = stringField(input, "table");
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new ConnectorError("VALIDATION_ERROR", "Invalid table identifier.", 400);
      const limit = Math.min(Math.max(Number(input.limit ?? 20) || 20, 1), 100);
      const data = await providerJson(
        await f(`${projectUrl}/rest/v1/${table}?select=*&limit=${limit}`, { headers: { apikey: token, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) }),
        "Supabase",
      );
      return { ok: true, data, summary: `Read up to ${limit} rows from ${table}.` };
    }
    throw new ConnectorError("VALIDATION_ERROR", `Supabase action "${action}" is not supported.`, 400);
  },
};

export const ADAPTERS: Record<string, ConnectorAdapter> = {
  github: githubAdapter,
  vercel: vercelAdapter,
  stripe: stripeAdapter,
  cloudflare: cloudflareAdapter,
  supabase: supabaseAdapter,
};

export function getAdapter(providerKey: string): ConnectorAdapter | null {
  return ADAPTERS[providerKey] ?? null;
}

const OAUTH_CONFIG: Record<string, { authorizeUrl: string; tokenUrl: string; scopes: string[]; envPrefix: string }> = {
  github: { authorizeUrl: "https://github.com/login/oauth/authorize", tokenUrl: "https://github.com/login/oauth/access_token", scopes: ["read:user", "repo"], envPrefix: "GITHUB" },
  vercel: { authorizeUrl: "https://vercel.com/oauth/authorize", tokenUrl: "https://api.vercel.com/login/oauth/token", scopes: [], envPrefix: "VERCEL" },
  supabase: { authorizeUrl: "https://api.supabase.com/v1/oauth/authorize", tokenUrl: "https://api.supabase.com/v1/oauth/token", scopes: [], envPrefix: "SUPABASE" },
  cloudflare: { authorizeUrl: "https://dash.cloudflare.com/oauth2/auth", tokenUrl: "https://dash.cloudflare.com/oauth2/token", scopes: [], envPrefix: "CLOUDFLARE" },
};

export interface OAuthConfigStatus {
  providerKey: string;
  configured: boolean;
  missing: string[];
}

export function oauthConfigStatus(providerKey: string): OAuthConfigStatus {
  const cfg = OAUTH_CONFIG[providerKey];
  if (!cfg) return { providerKey, configured: false, missing: ["oauth_not_supported"] };
  const id = readEnv(`CONNECTOR_${cfg.envPrefix}_CLIENT_ID`);
  const secret = readEnv(`CONNECTOR_${cfg.envPrefix}_CLIENT_SECRET`);
  const missing: string[] = [];
  if (!id) missing.push(`CONNECTOR_${cfg.envPrefix}_CLIENT_ID`);
  if (!secret) missing.push(`CONNECTOR_${cfg.envPrefix}_CLIENT_SECRET`);
  return { providerKey, configured: missing.length === 0, missing };
}

export function buildOAuthAuthorizeUrl(input: { providerKey: string; state: string; codeChallenge: string; redirectUri: string }): string {
  const cfg = OAUTH_CONFIG[input.providerKey];
  if (!cfg) throw new ConnectorError("CONNECTOR_NOT_CONFIGURED", `OAuth is not supported for ${input.providerKey}.`, 503);
  const clientId = readEnv(`CONNECTOR_${cfg.envPrefix}_CLIENT_ID`);
  if (!clientId) throw new ConnectorError("CONNECTOR_NOT_CONFIGURED", `OAuth client for ${input.providerKey} is not configured. Add CONNECTOR_${cfg.envPrefix}_CLIENT_ID.`, 503);
  const url = new URL(cfg.authorizeUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (cfg.scopes.length > 0) url.searchParams.set("scope", cfg.scopes.join(" "));
  return url.toString();
}

export async function exchangeOAuthCode(input: { providerKey: string; code: string; codeVerifier: string; redirectUri: string; fetchImpl?: typeof fetch }): Promise<{ accessToken: string; refreshToken?: string; scopes: string[]; raw: Record<string, unknown> }> {
  const cfg = OAUTH_CONFIG[input.providerKey];
  if (!cfg) throw new ConnectorError("CONNECTOR_NOT_CONFIGURED", `OAuth is not supported for ${input.providerKey}.`, 503);
  const clientId = readEnv(`CONNECTOR_${cfg.envPrefix}_CLIENT_ID`);
  const clientSecret = readEnv(`CONNECTOR_${cfg.envPrefix}_CLIENT_SECRET`);
  if (!clientId || !clientSecret) throw new ConnectorError("CONNECTOR_NOT_CONFIGURED", `OAuth client for ${input.providerKey} is not configured.`, 503);
  const f = requireFetch(input.fetchImpl);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  const response = await f(cfg.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = (await providerJson(response, `${input.providerKey} OAuth`)) as Record<string, unknown>;
  const accessToken = raw.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) throw new ConnectorError("CONNECTOR_AUTH_REQUIRED", "OAuth token exchange returned no access token.", 401);
  return {
    accessToken,
    ...(typeof raw.refresh_token === "string" ? { refreshToken: raw.refresh_token } : {}),
    scopes: typeof raw.scope === "string" ? raw.scope.split(/[,\s]+/).filter(Boolean) : [],
    raw,
  };
}

export { ConnectorVault } from "./vault";
export type { EncryptedCredential } from "./vault";
export { verifyConnectorWebhook, checkConnectionRateLimit, resetRateLimits, assertRateLimit } from "./security";
export type { RateLimitResult } from "./security";
export { ensureProviderCatalog, CONNECTOR_CATALOG } from "./catalog";
