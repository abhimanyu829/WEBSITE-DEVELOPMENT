import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

/** Real Cloudflare API v4 client. Credentials come from env; every method fails closed if missing/invalid. */
export class CloudflareClient {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(token?: string, fetchImpl?: typeof fetch) {
    const resolved = token ?? readEnv("CLOUDFLARE_API_TOKEN");
    if (!resolved) throw new AppError("PROVIDER_NOT_CONFIGURED", "Cloudflare is not configured. Set CLOUDFLARE_API_TOKEN.", 503);
    this.token = resolved;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.token);
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`https://api.cloudflare.com/client/v4${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let parsed: { success?: boolean; result?: T; errors?: Array<{ code?: number; message?: string }> } = {};
    try {
      parsed = text ? (JSON.parse(text) as typeof parsed) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok || parsed.success === false) {
      const detail = parsed.errors?.map((e) => e.message).filter(Boolean).join("; ") || text.slice(0, 200);
      throw new AppError(response.status === 401 || response.status === 403 ? "CONNECTOR_AUTH_REQUIRED" : "PROVIDER_ERROR", `Cloudflare API error (${response.status}): ${detail || "request failed"}`, response.status === 401 || response.status === 403 ? 401 : 502);
    }
    return parsed.result as T;
  }

  async verifyToken(): Promise<{ id: string; status: string }> {
    return this.request<{ id: string; status: string }>("/user/tokens/verify");
  }

  async listZones(): Promise<Array<{ id: string; name: string; status: string; name_servers?: string[] }>> {
    return this.request<Array<{ id: string; name: string; status: string; name_servers?: string[] }>>("/zones?per_page=50");
  }

  async findZoneByName(domain: string): Promise<{ id: string; name: string; status: string } | null> {
    const normalized = domain.trim().toLowerCase().replace(/\.$/, "");
    const zones = await this.request<Array<{ id: string; name: string; status: string }>>(`/zones?name=${encodeURIComponent(normalized)}&per_page=5`);
    return zones.find((zone) => String(zone.name).toLowerCase().replace(/\.$/, "") === normalized) ?? null;
  }

  async getDnsRecords(zoneId: string): Promise<Array<Record<string, unknown>>> {
    return this.request<Array<Record<string, unknown>>>(`/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=100`);
  }

  async purgeCache(zoneId: string, options: { purgeEverything?: boolean; files?: string[]; tags?: string[] } = { purgeEverything: true }): Promise<{ id: string }> {
    const body: Record<string, unknown> = options.purgeEverything ? { purge_everything: true } : {};
    if (!options.purgeEverything) {
      if (options.files?.length) body.files = options.files.slice(0, 100);
      if (options.tags?.length) body.tags = options.tags.slice(0, 100);
      if (!body.files && !body.tags) body.purge_everything = true;
    }
    return this.request<{ id: string }>(`/zones/${encodeURIComponent(zoneId)}/purge_cache`, { method: "POST", body: JSON.stringify(body) });
  }

  async getSslSetting(zoneId: string): Promise<string> {
    const result = await this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/ssl`);
    return String(result.value);
  }

  async setSslSetting(zoneId: string, mode: "off" | "flexible" | "full" | "strict"): Promise<{ value: string }> {
    return this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/ssl`, { method: "PATCH", body: JSON.stringify({ value: mode }) });
  }

  async setCacheLevel(zoneId: string, level: "bypass" | "basic" | "simplified" | "aggressive" | "standard"): Promise<{ value: string }> {
    return this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/cache_level`, { method: "PATCH", body: JSON.stringify({ value: level === "standard" ? "standard" : level }) });
  }

  async setAlwaysUseHttps(zoneId: string, enabled: boolean): Promise<{ value: string }> {
    return this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/always_use_https`, { method: "PATCH", body: JSON.stringify({ value: "on" }) });
  }

  async setSecurityLevel(zoneId: string, level: "essentially_off" | "low" | "medium" | "high" | "under_attack"): Promise<{ value: string }> {
    return this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/security_level`, { method: "PATCH", body: JSON.stringify({ value: level }) });
  }

  async setDnssec(zoneId: string, enabled: boolean): Promise<{ status: string }> {
    if (enabled) return this.request<{ status: string }>(`/zones/${encodeURIComponent(zoneId)}/dnssec`, { method: "POST" });
    return this.request<{ status: string }>(`/zones/${encodeURIComponent(zoneId)}/dnssec`, { method: "DELETE" });
  }

  async getProxySetting(zoneId: string): Promise<string> {
    const result = await this.request<{ value: string }>(`/zones/${encodeURIComponent(zoneId)}/settings/always_online`);
    return String(result.value);
  }

  /** Applies managed WAF ruleset (Cloudflare Managed Ruleset). */
  async enableManagedWaf(zoneId: string): Promise<unknown> {
    const body = {
      name: "default",
      kind: "zone",
      phase: "http_request_firewall_managed",
      rules: [
        {
          action: "execute",
          expression: "true",
          description: "GetLayers managed WAF",
          action_parameters: { id: "efb7b8c949ac4650a09736fc376e9aee" }, // Cloudflare Managed Ruleset
        },
      ],
    };
    return this.request(`/zones/${encodeURIComponent(zoneId)}/rulesets/phases/http_request_firewall_managed/entrypoint`, { method: "PUT", body: JSON.stringify(body) });
  }

  async setRateLimitRule(zoneId: string, requestsPerMinute: number, expression = "true"): Promise<unknown> {
    const body = {
      rules: [
        {
          action: "block",
          expression,
          description: "GetLayers adaptive rate limit",
          ratelimit: { characteristics: ["cf.colo.id", "ip.src"], period: 10, requests_per_period: Math.max(1, Math.round(requestsPerMinute / 6)), mitigation_timeout: 10 },
        },
      ],
    };
    return this.request(`/zones/${encodeURIComponent(zoneId)}/rulesets/phases/http_ratelimit/entrypoint`, { method: "PUT", body: JSON.stringify(body) });
  }

  async getAnalytics(zoneId: string): Promise<{ requests: number; threats: number; bandwidthBytes: number; cacheHitRatio: number | null }> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const query = `query($zoneTag: string, $since: Time) { viewer { zones(filter: {zoneTag: $zoneTag}) { httpRequests1dGroups(limit: 1, filter: {date_geq: $since}) { sum { requests threats bytes cachedBytes } } } } }`;
    const response = await this.fetchImpl("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { zoneTag: zoneId, since: since.slice(0, 10) } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare analytics returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { data?: { viewer?: { zones?: Array<{ httpRequests1dGroups?: Array<{ sum?: { requests?: number; threats?: number; bytes?: number; cachedBytes?: number } }> }> } }; errors?: Array<{ message?: string }> };
    const sum = data.data?.viewer?.zones?.[0]?.httpRequests1dGroups?.[0]?.sum;
    if (!sum) throw new AppError("PROVIDER_ERROR", data.errors?.[0]?.message ?? "Cloudflare analytics returned no data.", 502);
    const requests = Number(sum.requests ?? 0);
    const cached = Number(sum.cachedBytes ?? 0);
    const bytes = Number(sum.bytes ?? 0);
    return { requests, threats: Number(sum.threats ?? 0), bandwidthBytes: bytes, cacheHitRatio: bytes > 0 ? Math.round((cached / bytes) * 10000) / 100 : null };
  }
}
