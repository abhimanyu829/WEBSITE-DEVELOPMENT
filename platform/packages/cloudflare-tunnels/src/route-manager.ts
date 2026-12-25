import { randomUUID } from "node:crypto";
import { AppError } from "@getlayers/shared";
import { subdomainManagedHostname, SUBDOMAIN_ROOT } from "@getlayers/subdomains";
import type { TunnelRoutePlanInput, TunnelRouteRecord } from "./types";

const CLOUD_METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.google", "169.254.169.254", "100.100.100.200"]);
const FORBIDDEN_PROTOCOLS = new Set(["file:", "ftp:", "gopher:", "data:", "javascript:"]);

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Tunnel origin must be a valid URL.", 400, { code: "INVALID_TUNNEL_ORIGIN" });
  }
  if (FORBIDDEN_PROTOCOLS.has(parsed.protocol) || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new AppError("VALIDATION_ERROR", "Tunnel origin must use http or https.", 400, { code: "INVALID_TUNNEL_ORIGIN" });
  }
  if (parsed.username || parsed.password) {
    throw new AppError("VALIDATION_ERROR", "Tunnel origin must not contain credentials.", 400, { code: "INVALID_TUNNEL_ORIGIN" });
  }
  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (CLOUD_METADATA_HOSTS.has(normalizedHost)) {
    throw new AppError("EGRESS_DENIED", "Tunnel origin cannot target cloud metadata services.", 403, { code: "SSRF_BLOCKED" });
  }
  const port = parsed.port ? `:${parsed.port}` : "";
  const pathname = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return `${parsed.protocol}//${normalizedHost}${port}${pathname}`;
}

/** SSRF prevention: origin must exactly match an admin-registered origin allowlist entry. */
export function validateTunnelOrigin(originService: string, allowedOrigins: string[]): string {
  const normalized = normalizeOrigin(originService);
  const normalizedAllowlist = allowedOrigins.map((origin) => {
    try {
      return normalizeOrigin(origin);
    } catch {
      return "";
    }
  }).filter(Boolean);
  if (!normalizedAllowlist.includes(normalized)) {
    throw new AppError("FORBIDDEN", "Tunnel origin is not in the allowed origin list.", 403, {
      code: "TUNNEL_ORIGIN_NOT_ALLOWED",
      origin: normalized,
    });
  }
  return normalized;
}

export function validateTunnelHostname(hostname: string, options: { rootDomain?: string; allowCustomHostname?: boolean } = {}): string {
  const root = (options.rootDomain ?? SUBDOMAIN_ROOT).toLowerCase();
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!normalized || normalized.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(normalized) || normalized.includes("..")) {
    throw new AppError("VALIDATION_ERROR", "Tunnel hostname is invalid.", 400, { code: "INVALID_HOSTNAME" });
  }
  if (!subdomainManagedHostname(normalized, root) && options.allowCustomHostname !== true) {
    throw new AppError("VALIDATION_ERROR", `Tunnel hostname must be under ${root}.`, 400, { code: "INVALID_HOSTNAME" });
  }
  if (normalized === root) {
    throw new AppError("VALIDATION_ERROR", "Tunnel hostname cannot be the zone apex.", 400, { code: "INVALID_HOSTNAME" });
  }
  return normalized;
}

export function validateRouteServiceHost(originService: string): string {
  const normalized = normalizeOrigin(originService);
  const parsed = new URL(normalized);
  if (parsed.hostname === "0.0.0.0" || parsed.hostname === "[::]") {
    throw new AppError("VALIDATION_ERROR", "Tunnel origin must use a reachable host.", 400, { code: "INVALID_TUNNEL_ORIGIN" });
  }
  return normalized;
}

/**
 * Validates and plans a tunnel route. Hostnames are globally unique; a route
 * belonging to another tenant is reported as NOT_FOUND to avoid leaking its existence.
 */
export function planTunnelRoute(input: TunnelRoutePlanInput, actor: { orgId?: string | null; isAdmin?: boolean } = {}): TunnelRouteRecord {
  const hostname = validateTunnelHostname(input.hostname, { ...(input.rootDomain ? { rootDomain: input.rootDomain } : {}), ...(input.allowCustomHostname ? { allowCustomHostname: true } : {}) });
  const originService = validateTunnelOrigin(input.originService, input.allowedOrigins);
  if (!input.tunnelId) throw new AppError("VALIDATION_ERROR", "tunnelId is required.", 400);
  const existing = input.existingRoutes.find((route) => route.hostname.toLowerCase() === hostname);
  if (existing) {
    const sameTenant = input.orgId !== null && existing.orgId === input.orgId;
    if (!sameTenant && !actor.isAdmin) {
      throw new AppError("NOT_FOUND", "Route not found.", 404);
    }
    if (!sameTenant && actor.isAdmin) {
      throw new AppError("CONFLICT", "Hostname is already routed by another workspace.", 409, { code: "HOSTNAME_TAKEN" });
    }
    return {
      ...existing,
      originService,
      originTargetType: input.originTargetType,
      originTargetId: input.originTargetId,
      path: input.path ?? existing.path ?? "*",
      status: "active",
    };
  }
  return {
    id: randomUUID(),
    tunnelId: input.tunnelId,
    orgId: input.orgId,
    hostname,
    originService,
    originTargetType: input.originTargetType,
    originTargetId: input.originTargetId,
    path: input.path ?? "*",
    status: "active",
    metadata: {},
  };
}

export function assertRouteBelongsToOrg(route: Pick<TunnelRouteRecord, "orgId">, orgId: string | null, isAdmin = false): void {
  if (isAdmin) return;
  if (!orgId || route.orgId !== orgId) throw new AppError("NOT_FOUND", "Route not found.", 404);
}

export function filterRoutesForOrg(routes: TunnelRouteRecord[], orgId: string, isAdmin = false): TunnelRouteRecord[] {
  if (isAdmin) return routes;
  return routes.filter((route) => route.orgId === orgId);
}

/** Validates server health-check URLs (SSRF prevention: no metadata/link-local/credentials). */
export function validateServerHealthCheckUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new AppError("VALIDATION_ERROR", "Health check URL is invalid.", 400, { code: "INVALID_HEALTH_CHECK_URL" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "Health check URL must use http or https.", 400, { code: "INVALID_HEALTH_CHECK_URL" });
  }
  if (parsed.username || parsed.password) {
    throw new AppError("VALIDATION_ERROR", "Health check URL must not contain credentials.", 400, { code: "INVALID_HEALTH_CHECK_URL" });
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (CLOUD_METADATA_HOSTS.has(host) || host.endsWith(".metadata.google.internal") || host === "metadata.azure.com" || host === "100.100.100.200") {
    throw new AppError("EGRESS_DENIED", "Health check URL cannot target cloud metadata services.", 403, { code: "SSRF_BLOCKED" });
  }
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "0.0.0.0" || host === "::" || host === "::1") {
    throw new AppError("EGRESS_DENIED", "Health check URL cannot target loopback or unspecified addresses.", 403, { code: "SSRF_BLOCKED" });
  }
  if (/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)) {
    throw new AppError("EGRESS_DENIED", "Health check URL cannot target private or link-local IPv4 addresses.", 403, { code: "SSRF_BLOCKED" });
  }
  if (/^(?:fc|fd|fe80|ff|::ffff:)/i.test(host)) {
    throw new AppError("EGRESS_DENIED", "Health check URL cannot target private, link-local, or mapped IPv6 addresses.", 403, { code: "SSRF_BLOCKED" });
  }
  return parsed.toString();
}
