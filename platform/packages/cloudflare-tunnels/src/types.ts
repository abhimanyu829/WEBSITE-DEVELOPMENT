export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type TunnelStatus = "provisioning" | "active" | "degraded" | "down";
export type TunnelFallbackMode = "service_unavailable" | "direct_origin_with_warning";
export type TunnelOriginTargetType = "self_hosted_server" | "remote_vm_sandbox";

export interface TunnelRecord {
  id: string;
  tunnelName: string;
  tunnelId: string;
  tunnelTokenHash: string;
  tokenPresent: boolean;
  status: TunnelStatus;
  fallbackMode: TunnelFallbackMode;
  fallbackOriginUrl: string | null;
  accountId: string | null;
  zoneId: string | null;
  lastHealthCheckAt: string | null;
  lastHealthStatus: string | null;
  metadata?: Record<string, unknown>;
}

export interface TunnelRouteRecord {
  id: string;
  tunnelId: string;
  orgId: string | null;
  hostname: string;
  originService: string;
  originTargetType: TunnelOriginTargetType;
  originTargetId: string | null;
  path: string;
  status: string;
  metadata?: Record<string, unknown>;
}

export interface TunnelRoutePlanInput {
  tunnelId: string;
  orgId: string | null;
  hostname: string;
  originService: string;
  originTargetType: TunnelOriginTargetType;
  originTargetId: string | null;
  allowedOrigins: string[];
  existingRoutes: TunnelRouteRecord[];
  rootDomain?: string;
  allowCustomHostname?: boolean;
  path?: string;
}

export interface TunnelDnsRecord {
  type: "CNAME";
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

export interface TunnelDnsResult {
  recordId: string | null;
  hostname: string;
  cnameTarget: string;
  status: "created" | "updated" | "simulated";
  raw?: Record<string, unknown>;
}

export interface CloudflareDnsManager {
  createCname(input: { hostname: string; tunnelId: string; zoneId?: string | null }): Promise<TunnelDnsResult>;
  deleteRecord(recordId: string): Promise<void>;
  findRecord(input: { hostname: string; zoneId?: string | null }): Promise<{ recordId: string; content: string } | null>;
}

export interface CloudflareTunnelConfigManager {
  /** Pushes the ingress route table to Cloudflare Zero Trust tunnel configuration API. */
  syncIngress(input: {
    tunnelId: string;
    routes: Array<{ hostname: string; originService: string }>;
    fallbackService?: string;
    accountId?: string | null;
  }): Promise<{ updated: boolean; status: number }>;
}

export interface TunnelDaemonTransport {
  reconnect(input: { tunnelId: string; tunnelName: string; tokenEnvVar?: string | null }): Promise<{ connected: boolean; detail?: Record<string, unknown> }>;
  health(input: { tunnelId: string; tunnelName: string }): Promise<{ ok: boolean; detail?: Record<string, unknown> }>;
}

export interface TunnelHealthInput {
  daemonConnected: boolean | null;
  apiReachable: boolean | null;
  routeFailures: number;
  lastStatus?: string | null;
}

export interface TunnelHealthResult {
  status: TunnelStatus;
  ok: boolean;
  reason: string;
}

