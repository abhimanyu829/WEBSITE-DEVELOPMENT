import { AppError } from "@getlayers/shared";
import type { TunnelHealthInput, TunnelHealthResult, TunnelRecord, TunnelRouteRecord } from "./types";

/** Deterministic tunnel health evaluation (down if daemon/API unreachable or all routes failing). */
export function evaluateTunnelHealth(input: TunnelHealthInput): TunnelHealthResult {
  if (input.daemonConnected === false) return { status: "down", ok: false, reason: "daemon_disconnected" };
  if (input.apiReachable === false) return { status: "down", ok: false, reason: "cloudflare_api_unreachable" };
  if (input.routeFailures > 0) return { status: "degraded", ok: false, reason: `route_failures=${input.routeFailures}` };
  if (input.daemonConnected === null || input.apiReachable === null) return { status: "degraded", ok: false, reason: "health_unknown" };
  return { status: "active", ok: true, reason: "healthy" };
}

export function summarizeTunnelHealth(rows: Array<Pick<TunnelRecord, "status" | "lastHealthCheckAt">>, routeCounts: Map<string, number>): {
  total: number;
  active: number;
  degraded: number;
  down: number;
  totalRoutes: number;
} {
  const out = { total: rows.length, active: 0, degraded: 0, down: 0, totalRoutes: 0 };
  for (const row of rows) {
    if (row.status === "active") out.active += 1;
    else if (row.status === "degraded" || row.status === "provisioning") out.degraded += 1;
    else out.down += 1;
  }
  for (const count of routeCounts.values()) out.totalRoutes += count;
  return out;
}

export function routeHealthSummary(routes: Array<Pick<TunnelRouteRecord, "status">>): { active: number; inactive: number } {
  return {
    active: routes.filter((r) => r.status === "active").length,
    inactive: routes.filter((r) => r.status !== "active").length,
  };
}

export function assertRouteAccessible(route: TunnelRouteRecord, input: { isAdmin?: boolean; orgId?: string | null }): void {
  if (input.isAdmin) return;
  if (!input.orgId || route.orgId !== input.orgId) throw new AppError("NOT_FOUND", "Route not found.", 404);
}
