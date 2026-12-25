# Runbook: sandbox leak / runaway sandbox

1. Identify: `/admin/sandboxes` for active handles and expiry; worker logs `sandbox.orphans_cleaned`; hosting/egress provider alerts.
2. Contain: force destroy via sandbox provider console/API; run `POST /api/admin/sandboxes/cleanup` (marks expired rows destroyed and audits); rotate `SANDBOX_SERVICE_TOKEN`.
3. Verify baseline: sandbox must be non-root, read-only rootfs, no service-account token, default-deny egress (no 10/8, 172.16/12, 192.168/16, 169.254.0.0/16, metadata hosts), CPU/memory/PID limits, wall-clock TTL.
4. Check whether any generated code reached control-plane secrets: control plane never executes generated code; previews/hosting use CSP sandbox with `connect-src 'none'`. Review logs for `process.env` access (invariant gate) and rotate provider keys if exposure suspected.
5. Postmortem: add regression test (command allowlist, egress policy, path policy).

## Phases 25-35 AI runtime containment
If generated-code or terminal execution is suspected, use **Admin -> Security operations -> Live sessions** to terminate the AI agent and isolate the workspace (reversible quarantine; snapshots/data preserved), then confirm the terminal broker and workspace runtime entries in `/admin/security/revocations`. Structured terminal requests and redacted execution metadata are available in `/admin/security/terminal`; raw source requires break-glass with MFA, reason, expiry and (enterprise) a second admin.
