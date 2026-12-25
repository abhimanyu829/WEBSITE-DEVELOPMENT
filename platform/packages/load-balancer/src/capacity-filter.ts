import type { LoadBalancerServer } from "./types";

export function hasCapacity(server: LoadBalancerServer): boolean {
  if (server.activeDeployments >= server.maxConcurrentDeployments) return false;
  if (server.cpuPercent >= server.maxCpuPercent) return false;
  if (server.memoryPercent >= server.maxMemoryPercent) return false;
  return true;
}

/** Filters candidates to servers that are below concurrency, CPU and memory thresholds. */
export function filterCapacityAvailable(servers: LoadBalancerServer[]): LoadBalancerServer[] {
  return servers.filter(hasCapacity);
}

export function utilizationPercent(server: LoadBalancerServer): number {
  const deploymentPct = (server.activeDeployments / Math.max(1, server.maxConcurrentDeployments)) * 100;
  return Math.max(deploymentPct, server.cpuPercent, server.memoryPercent);
}

export interface CapacityAlert {
  serverId: string;
  thresholdPct: number;
  utilizationPct: number;
  shouldAlert: boolean;
  reason: string;
}

export function evaluateCapacityAlert(server: LoadBalancerServer, thresholdPct = 80): CapacityAlert {
  const pct = utilizationPercent(server);
  return {
    serverId: server.id,
    thresholdPct,
    utilizationPct: Math.round(pct * 100) / 100,
    shouldAlert: pct >= thresholdPct,
    reason: pct >= thresholdPct ? `Server ${server.name} reached ${Math.round(pct)}% capacity (threshold ${thresholdPct}%).` : "below_threshold",
  };
}
