import type { LoadBalancerServer } from "./types";

/** Healthy, non-maintenance, non-draining candidates only. Unhealthy rows never reach scoring. */
export function filterHealthyServers(servers: LoadBalancerServer[]): LoadBalancerServer[] {
  return servers.filter((server) => server.isHealthy && !server.maintenanceMode && !server.draining);
}

export interface ServerRowLike {
  id?: unknown;
  name?: unknown;
  hostname?: unknown;
  region?: unknown;
  provider?: unknown;
  status?: unknown;
  maintenance?: unknown;
  metadata?: unknown;
}

export interface ServerConfigLike {
  server_id?: unknown;
  pool_key?: unknown;
  weight?: unknown;
  max_concurrent_deployments?: unknown;
  max_cpu_percent?: unknown;
  max_memory_percent?: unknown;
  is_healthy?: unknown;
  maintenance_mode?: unknown;
  draining?: unknown;
  active_connections?: unknown;
  current_cpu_percent?: unknown;
  current_memory_percent?: unknown;
  last_health_check_at?: unknown;
}

function num(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

export function normalizeServerCandidate(serverRow: ServerRowLike, configRow?: ServerConfigLike | null, activeDeployments = 0): LoadBalancerServer {
  const serverStatus = str(serverRow.status, "unknown");
  const serverMaintenance = serverRow.maintenance === true;
  const meta = (serverRow.metadata && typeof serverRow.metadata === "object" ? serverRow.metadata : {}) as Record<string, unknown>;
  const metadataHealthy = typeof meta.healthy === "boolean" ? meta.healthy : null;
  const metadataCpu = num(meta.cpu_percent ?? meta.cpuPercent, 0);
  const metadataMemory = num(meta.memory_percent ?? meta.memoryPercent, 0);
  const configHealthy = configRow?.is_healthy;
  const healthy = configRow ? configHealthy !== false && serverStatus !== "unhealthy" && serverStatus !== "offline" && metadataHealthy !== false : serverStatus === "healthy" && metadataHealthy !== false;
  return {
    id: str(serverRow.id, ""),
    name: str(serverRow.name ?? serverRow.hostname, "server"),
    hostname: str(serverRow.hostname, "unknown"),
    region: str(serverRow.region, "global"),
    provider: str(serverRow.provider, "self-hosted"),
    poolKey: str(configRow?.pool_key, "default"),
    originUrl: typeof meta.origin_url === "string" ? meta.origin_url : typeof meta.originUrl === "string" ? meta.originUrl : undefined,
    weight: Math.max(1, Math.trunc(num(configRow?.weight, 100))),
    maxConcurrentDeployments: Math.max(1, Math.trunc(num(configRow?.max_concurrent_deployments, 10))),
    activeDeployments: Math.max(0, Math.trunc(num(activeDeployments, 0))),
    activeConnections: Math.max(0, Math.trunc(num(configRow?.active_connections, activeDeployments))),
    cpuPercent: Math.min(100, Math.max(0, num(configRow?.current_cpu_percent, metadataCpu))),
    memoryPercent: Math.min(100, Math.max(0, num(configRow?.current_memory_percent, metadataMemory))),
    maxCpuPercent: Math.min(100, Math.max(1, Math.trunc(num(configRow?.max_cpu_percent, 80)))),
    maxMemoryPercent: Math.min(100, Math.max(1, Math.trunc(num(configRow?.max_memory_percent, 80)))),
    isHealthy: healthy,
    maintenanceMode: serverMaintenance || configRow?.maintenance_mode === true,
    draining: configRow?.draining === true,
    lastHealthCheckAt: typeof configRow?.last_health_check_at === "string" ? configRow.last_health_check_at : null,
  };
}
