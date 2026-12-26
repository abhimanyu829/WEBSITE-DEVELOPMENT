import { AppError } from "@getlayers/shared";
import type { CloudflareDnsManager, CloudflareTunnelConfigManager, FetchLike, TunnelDnsRecord, TunnelDnsResult } from "./types";

export function buildCnameTarget(tunnelId: string): string {
  const normalized = tunnelId.trim().toLowerCase();
  if (!normalized) throw new AppError("VALIDATION_ERROR", "tunnelId is required for CNAME creation.", 400);
  return `${normalized}.cfargotunnel.com`;
}

export function buildTunnelCnameRecord(hostname: string, tunnelId: string): TunnelDnsRecord {
  return {
    type: "CNAME",
    name: hostname.trim().toLowerCase(),
    content: buildCnameTarget(tunnelId),
    proxied: true,
    ttl: 1,
  };
}

export interface CloudflareDnsOptions {
  apiToken?: string | null;
  zoneId?: string | null;
  accountId?: string | null;
  fetchImpl?: FetchLike;
  apiBase?: string;
  /** When true (tests/simulations) no network call is made; persistence is handled by caller. */
  dryRun?: boolean;
}

interface CloudflareApiDnsRecord {
  id?: string;
  name?: string;
  type?: string;
  content?: string;
}

/**
 * Thin wrapper over Cloudflare DNS API v4 (Phase 22 Cloudflare integration).
 * Fails closed when the API token or zone id is missing; never logs the token.
 */
const CF_ZONE_RE = /^[a-f0-9]{32}$/i;
const CF_ID_RE = /^[a-z0-9][a-z0-9_-]{0,127}$/i;

function assertValidApiBase(raw: string): string {
  const cleaned = raw.replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Cloudflare API base URL is invalid.", 400);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new AppError("VALIDATION_ERROR", "Cloudflare API base URL must use https without credentials, query, or fragment.", 400);
  }
  if (parsed.origin !== "https://api.cloudflare.com") {
    throw new AppError("EGRESS_DENIED", "Cloudflare API base URL must target https://api.cloudflare.com.", 403, { code: "INVALID_API_BASE" });
  }
  if (parsed.pathname !== "/client/v4" && !parsed.pathname.startsWith("/client/v4/")) {
    throw new AppError("EGRESS_DENIED", "Cloudflare API base path must start with /client/v4.", 403, { code: "INVALID_API_BASE" });
  }
  return cleaned;
}

export function createCloudflareDnsManager(options: CloudflareDnsOptions): CloudflareDnsManager {
  const apiBase = assertValidApiBase(options.apiBase ?? "https://api.cloudflare.com/client/v4");
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input as string, init));
  const zoneId = options.zoneId ?? null;

  function requireConfig(requestedZoneId?: string | null): { token: string; zone: string } {
    const token = options.apiToken;
    if (!token || !token.trim()) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", "CLOUDFLARE_API_TOKEN is not configured for tunnel DNS management.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
    }
    const zone = (requestedZoneId ?? zoneId ?? "").trim();
    if (!zone) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", "CLOUDFLARE_ZONE_ID_ABHIBHIDEVELOPER_TECH is not configured.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
    }
    if (!CF_ZONE_RE.test(zone)) {
      throw new AppError("VALIDATION_ERROR", "Cloudflare zone ID is invalid.", 400, { code: "INVALID_ZONE_ID" });
    }
    return { token: token.trim(), zone };
  }

  async function api<T>(path: string, init: RequestInit, requestedZoneId?: string | null): Promise<T[]> {
    const { token, zone } = requireConfig(requestedZoneId);
    const response = await fetchImpl(`${apiBase}/zones/${encodeURIComponent(zone)}${path}`, {
      ...init,
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text().catch(() => "");
    let body: { success?: boolean; result?: T[]; errors?: Array<{ message?: string }> } = {};
    try {
      body = text ? (JSON.parse(text) as typeof body) : {};
    } catch {
      body = {};
    }
    if (!response.ok || body.success === false) {
      throw new AppError("PROVIDER_ERROR", `Cloudflare DNS request failed (HTTP ${response.status}).`, 502, { status: response.status, error: body.errors?.[0]?.message ?? null });
    }
    return Array.isArray(body.result) ? body.result : [];
  }

  return {
    async findRecord(input): Promise<{ recordId: string; content: string } | null> {
      if (options.dryRun) return null;
      const records = await api<CloudflareApiDnsRecord>(`/dns_records?type=CNAME&name=${encodeURIComponent(input.hostname)}`, { method: "GET" }, input.zoneId);
      const found = records.find((r) => r.name?.toLowerCase() === input.hostname.toLowerCase());
      if (!found?.id) return null;
      return { recordId: found.id, content: String(found.content ?? "") };
    },
    async createCname(input): Promise<TunnelDnsResult> {
      const payload = buildTunnelCnameRecord(input.hostname, input.tunnelId);
      if (options.dryRun) {
        return { recordId: null, hostname: payload.name, cnameTarget: payload.content, status: "simulated" };
      }
      const existing = await this.findRecord({ hostname: payload.name, ...(input.zoneId ? { zoneId: input.zoneId } : {}) });
      if (existing) {
        if (!CF_ID_RE.test(existing.recordId)) throw new AppError("VALIDATION_ERROR", "Existing Cloudflare DNS record ID is invalid.", 400);
        const records = await api<CloudflareApiDnsRecord>(`/dns_records/${encodeURIComponent(existing.recordId)}`, { method: "PUT", body: JSON.stringify(payload) }, input.zoneId);
        return { recordId: records[0]?.id ?? existing.recordId, hostname: payload.name, cnameTarget: payload.content, status: "updated", raw: records[0] as Record<string, unknown> };
      }
      const records = await api<CloudflareApiDnsRecord>("/dns_records", { method: "POST", body: JSON.stringify(payload) }, input.zoneId);
      return { recordId: records[0]?.id ?? null, hostname: payload.name, cnameTarget: payload.content, status: "created", raw: records[0] as Record<string, unknown> };
    },
    async deleteRecord(recordId: string): Promise<void> {
      if (options.dryRun) return;
      if (!CF_ID_RE.test(recordId)) throw new AppError("VALIDATION_ERROR", "Cloudflare DNS record ID is invalid.", 400);
      await api<CloudflareApiDnsRecord>(`/dns_records/${encodeURIComponent(recordId)}`, { method: "DELETE" });
    },
  };
}

/**
 * Thin wrapper over Cloudflare Zero Trust tunnel configuration API v4.
 * Pushes hostname -> origin ingress rules; fails closed without API token/account id.
 */
export function createCloudflareTunnelConfigManager(options: CloudflareDnsOptions): CloudflareTunnelConfigManager {
  const apiBase = assertValidApiBase(options.apiBase ?? "https://api.cloudflare.com/client/v4");
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input as string, init));
  const defaultAccountId = options.accountId ?? null;
  return {
    async syncIngress(input) {
      const token = options.apiToken;
      if (!token || !token.trim()) {
        throw new AppError("PROVIDER_NOT_CONFIGURED", "CLOUDFLARE_API_TOKEN is not configured for tunnel configuration.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
      }
      const account = (input.accountId ?? defaultAccountId ?? "").trim();
      if (!account) {
        throw new AppError("PROVIDER_NOT_CONFIGURED", "CLOUDFLARE_ACCOUNT_ID is not configured for tunnel configuration.", 503, { code: "PROVIDER_NOT_CONFIGURED" });
      }
      if (!CF_ID_RE.test(account)) {
        throw new AppError("VALIDATION_ERROR", "Cloudflare account ID is invalid.", 400);
      }
      if (!input.tunnelId || !CF_ID_RE.test(input.tunnelId)) {
        throw new AppError("VALIDATION_ERROR", "tunnelId is invalid.", 400);
      }
      const ingress = [
        ...input.routes.map((route) => ({ hostname: route.hostname.toLowerCase(), service: route.originService })),
        { service: input.fallbackService ?? "http_status:404" },
      ];
      const response = await fetchImpl(`${apiBase}/accounts/${encodeURIComponent(account)}/cfd_tunnel/${encodeURIComponent(input.tunnelId)}/configurations`, {
        method: "PUT",
        redirect: "error",
        headers: { "content-type": "application/json", authorization: `Bearer ${token.trim()}` },
        body: JSON.stringify({ config: { ingress } }),
        signal: AbortSignal.timeout(15_000),
      });
      let body: { success?: boolean; errors?: Array<{ message?: string }> } = {};
      try {
        body = (await response.json()) as typeof body;
      } catch {
        body = {};
      }
      if (!response.ok || body.success === false) {
        throw new AppError("PROVIDER_ERROR", `Cloudflare tunnel configuration update failed (HTTP ${response.status}).`, 502, { status: response.status, error: body.errors?.[0]?.message ?? null });
      }
      return { updated: true, status: response.status };
    },
  };
}
