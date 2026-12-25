export const LOAD_BALANCING_ALGORITHMS = ["least_load", "least_connections", "weighted_round_robin", "affinity"] as const;
export type LoadBalancingAlgorithm = (typeof LOAD_BALANCING_ALGORITHMS)[number];

export function isLoadBalancingAlgorithm(value: unknown): value is LoadBalancingAlgorithm {
  return typeof value === "string" && (LOAD_BALANCING_ALGORITHMS as readonly string[]).includes(value);
}

export interface LoadBalancerServer {
  id: string;
  name: string;
  hostname: string;
  region: string;
  provider: string;
  poolKey: string;
  originUrl?: string | undefined;
  weight: number;
  maxConcurrentDeployments: number;
  activeDeployments: number;
  activeConnections: number;
  cpuPercent: number;
  memoryPercent: number;
  maxCpuPercent: number;
  maxMemoryPercent: number;
  isHealthy: boolean;
  maintenanceMode: boolean;
  draining: boolean;
  lastHealthCheckAt: string | null;
  platformManaged?: boolean | undefined;
}

export interface ServerScore {
  serverId: string;
  score: number;
  reason: string;
  details: Record<string, number | string | boolean>;
}

export interface LoadBalancerState {
  weightedRoundRobin: Map<string, Map<string, number>>;
  affinity: Map<string, string>;
}

export function createLoadBalancerState(): LoadBalancerState {
  return { weightedRoundRobin: new Map(), affinity: new Map() };
}

export interface SelectionContext {
  algorithm: LoadBalancingAlgorithm;
  poolKey?: string;
  affinityKey?: string | null;
  previousServerId?: string | null;
  state?: LoadBalancerState;
  /** Deterministic weighted round-robin cursor (e.g. prior decision count); used when no in-memory state is shared. */
  sequenceIndex?: number | undefined;
}

export interface SelectionResult {
  server: LoadBalancerServer;
  candidates: LoadBalancerServer[];
  scores: ServerScore[];
  algorithm: LoadBalancingAlgorithm;
  reason: string;
}

export interface FailoverDecisionRecord {
  attempt: number;
  algorithm: LoadBalancingAlgorithm;
  candidateServerIds: string[];
  selectedServerId: string | null;
  status: "selected" | "failover" | "capacity_exhausted" | "failed";
  scores: Record<string, number>;
  reason: string;
  error?: string;
}

export interface FailoverResult<T> {
  result: T;
  server: LoadBalancerServer;
  decisions: FailoverDecisionRecord[];
  attempts: number;
}
