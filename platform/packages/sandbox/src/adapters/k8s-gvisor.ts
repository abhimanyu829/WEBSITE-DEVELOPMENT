import { RemoteSandboxProvider } from "../index";

/**
 * Second sandbox adapter (Phase 13): Kubernetes + gVisor/Kata microVM pool.
 * It speaks the same remote sandbox service contract as the E2B/Daytona
 * adapters, so switching providers is a configuration change, not a rewrite.
 *
 * Required service guarantees: non-root pod, read-only rootfs, writable
 * workspace volume, no service-account token mounted, NetworkPolicy default
 * deny egress (no private ranges, no 169.254.169.254), CPU/memory/PID limits
 * and wall-clock TTL cleanup.
 */
export class K8sGvisorSandboxProvider extends RemoteSandboxProvider {
  constructor(baseUrl: string, token: string) {
    super(baseUrl, token, "k8s-gvisor");
  }
}
