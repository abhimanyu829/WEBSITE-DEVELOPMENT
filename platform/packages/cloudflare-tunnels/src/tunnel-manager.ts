import { createHash } from "node:crypto";
import { AppError } from "@getlayers/shared";
import type { TunnelFallbackMode, TunnelRecord, TunnelStatus } from "./types";

export const TUNNEL_TOKEN_ENV_VARS = ["CLOUDFLARE_TUNNEL_TOKEN_MAIN", "CLOUDFLARE_TUNNEL_TOKEN_BACKUP"] as const;

/** Tunnel tokens are only ever persisted as SHA-256 hashes. */
export function hashTunnelToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) throw new AppError("VALIDATION_ERROR", "Tunnel token must not be empty.", 400);
  return createHash("sha256").update(trimmed).digest("hex");
}

export function requireTunnelToken(token: string | undefined | null): string {
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Cloudflare Tunnel token is not configured.", 503, { code: "PROVIDER_NOT_CONFIGURED", envVar: "CLOUDFLARE_TUNNEL_TOKEN_MAIN" });
  }
  return token.trim();
}

export function tunnelEnvPresence(envLookup: (key: string) => string | undefined): Array<{ name: string; configured: boolean }> {
  return TUNNEL_TOKEN_ENV_VARS.map((name) => {
    const value = envLookup(name);
    return { name, configured: typeof value === "string" && value.trim().length > 0 };
  });
}

export function buildTunnelRecord(input: {
  id: string;
  tunnelName: string;
  tunnelId: string;
  tunnelToken: string;
  accountId?: string | null;
  zoneId?: string | null;
  fallbackMode?: TunnelFallbackMode;
  fallbackOriginUrl?: string | null;
  status?: TunnelStatus;
}): TunnelRecord {
  const token = requireTunnelToken(input.tunnelToken);
  return {
    id: input.id,
    tunnelName: input.tunnelName,
    tunnelId: input.tunnelId,
    tunnelTokenHash: hashTunnelToken(token),
    tokenPresent: true,
    status: input.status ?? "provisioning",
    fallbackMode: input.fallbackMode ?? "service_unavailable",
    fallbackOriginUrl: input.fallbackOriginUrl ?? null,
    accountId: input.accountId ?? null,
    zoneId: input.zoneId ?? null,
    lastHealthCheckAt: null,
    lastHealthStatus: null,
  };
}

/** Admin-safe view: drops token hash and metadata secrets, exposes presence only. */
export function maskTunnelRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "tunnel_token_hash" || key === "tunnelTokenHash" || key === "token" || key === "tunnelToken") continue;
    out[key] = value;
  }
  out.token_present = row.token_present !== false;
  out.tokenPresent = row.token_present !== false;
  return out;
}

export function rotateTunnelToken(row: TunnelRecord, newToken: string): TunnelRecord {
  const token = requireTunnelToken(newToken);
  return {
    ...row,
    tunnelTokenHash: hashTunnelToken(token),
    tokenPresent: true,
    status: "provisioning",
    metadata: { ...(row.metadata ?? {}), tokenRotatedAt: new Date().toISOString() },
  };
}

export function markTunnelReconnecting(row: TunnelRecord): TunnelRecord {
  return { ...row, status: "provisioning" };
}

export function applyTunnelHealth(row: TunnelRecord, status: TunnelStatus, checkedAt: string, detail?: Record<string, unknown>): TunnelRecord {
  return {
    ...row,
    status,
    lastHealthCheckAt: checkedAt,
    lastHealthStatus: status,
    ...(detail ? { metadata: { ...(row.metadata ?? {}), lastHealthDetail: detail } } : {}),
  };
}

export interface TunnelFallbackResolution {
  mode: "service_unavailable" | "direct_origin_with_warning";
  available: boolean;
  originUrl?: string;
  warning?: string;
  error?: { code: "SERVICE_UNAVAILABLE"; message: string };
}

/** Fallback is explicit/admin-configurable; never silent. */
export function resolveTunnelFallback(tunnel: Pick<TunnelRecord, "fallbackMode" | "fallbackOriginUrl" | "status">): TunnelFallbackResolution {
  if (tunnel.status === "active") return { mode: tunnel.fallbackMode, available: true };
  if (tunnel.fallbackMode === "direct_origin_with_warning" && tunnel.fallbackOriginUrl) {
    return {
      mode: "direct_origin_with_warning",
      available: true,
      originUrl: tunnel.fallbackOriginUrl,
      warning: "Cloudflare Tunnel is unavailable; serving via direct origin fallback (admin-configured).",
    };
  }
  return {
    mode: tunnel.fallbackMode,
    available: false,
    error: { code: "SERVICE_UNAVAILABLE", message: "Cloudflare Tunnel is unavailable and fallback is disabled." },
  };
}
