import { BlockList, isIP } from "node:net";

export interface EgressPolicy {
  defaultDeny: boolean;
  allowedHosts: string[];
  blockedCidrs?: string[];
}

export interface EgressValidation {
  ok: boolean;
  issues: string[];
}

const BLOCKED_NAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.azure.com",
  "metadata",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];

const BLOCK_LIST = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["255.255.255.255", 32],
] as const) {
  BLOCK_LIST.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  BLOCK_LIST.addSubnet(network, prefix, "ipv6");
}

function parseHostLiteral(raw: string): { host: string; port: string | null } | null {
  const trimmed = String(raw ?? "").trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return null;
  // Userinfo, whitespace, zone IDs, backslashes and control characters are never valid host entries.
  if (/[@\s\\/\u0000-\u001f\u007f%]/.test(trimmed)) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end < 0) return null;
    const host = trimmed.slice(1, end);
    const rest = trimmed.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    if (rest) {
      const port = Number(rest.slice(1));
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    }
    return { host, port: rest ? rest.slice(1) : null };
  }
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount === 1) {
    const [host, port] = trimmed.split(":");
    if (!host || !port || !/^\d{1,5}$/.test(port)) return null;
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
    return { host, port };
  }
  if (colonCount > 1) return { host: trimmed, port: null };
  return { host: trimmed, port: null };
}

function parseCanonicalIpv4(host: string): string | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  for (const part of parts) {
    // Reject leading-zero/octal forms, hex, signs and empty octets.
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
  }
  return parts.join(".");
}

function isNumericLikeHost(host: string): boolean {
  return /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$/i.test(host);
}

function isBlockedHostName(input: string): boolean {
  let normalized = String(input ?? "").toLowerCase().replace(/\.+$/, "");
  if (!normalized || normalized.length > 253) return true;
  // Strip wildcard prefix for classification; only a leading "*.domain" is permitted.
  if (normalized.startsWith("*.")) normalized = normalized.slice(2);
  if (!normalized || normalized.includes("*")) return true;
  if (BLOCKED_NAMES.has(normalized)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;
  if (normalized === "localhost" || normalized.endsWith(".localhost")) return true;

  if (normalized.includes(":")) {
    if (isIP(normalized) !== 6) return true;
    return BLOCK_LIST.check(normalized, "ipv6");
  }

  const ipVersion = isIP(normalized);
  if (ipVersion === 6) return BLOCK_LIST.check(normalized, "ipv6");
  if (ipVersion === 4) {
    const canonical = parseCanonicalIpv4(normalized);
    if (!canonical) return true;
    return BLOCK_LIST.check(canonical, "ipv4");
  }

  // Any all-numeric/dotted/hex shorthand is an ambiguous IPv4 literal: reject
  // instead of letting it resolve as octal/hex/integer shorthand.
  if (isNumericLikeHost(normalized)) return true;

  // Require a syntactically valid DNS hostname with at least one dot; single-label
  // names can reach internal services behind the sandbox network boundary.
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(normalized)) return true;
  return false;
}

/** Returns true for loopback, RFC1918, link-local, CGNAT/metadata and IPv6 local ranges. */
export function isBlockedEgressHost(host: string): boolean {
  const parsed = parseHostLiteral(host);
  if (!parsed) return true;
  return isBlockedHostName(parsed.host);
}

/**
 * Validates a sandbox egress configuration against the security baseline:
 * default-deny required, no private-network or cloud-metadata destinations in
 * the allowlist. Callers must refuse to provision a sandbox if `ok` is false.
 */
export function validateEgressPolicy(policy: EgressPolicy): EgressValidation {
  const issues: string[] = [];
  if (!policy.defaultDeny) issues.push("Egress must be default-deny.");
  if (!Array.isArray(policy.allowedHosts)) issues.push("allowedHosts must be an array.");
  for (const host of policy.allowedHosts ?? []) {
    if (typeof host !== "string" || host.length === 0) issues.push("Empty egress host entry.");
    else if (isBlockedEgressHost(host)) issues.push(`Blocked egress destination in allowlist: ${host}`);
    else if (/[*/]/.test(host) && !/^\*\.(?![0-9.]+$)[a-z0-9.-]+\.?[a-z]{2,}$/i.test(host)) issues.push(`Over-broad egress wildcard: ${host}`);
    else if (/^[0-9a-f:.]+$/i.test(host) && parseHostLiteral(host) === null) issues.push(`Ambiguous IP literal in allowlist: ${host}`);
    else if (/^(?:0x|0\d|\d+$)/i.test(host.split(":")[0] ?? "")) issues.push(`Non-canonical IP literal in allowlist: ${host}`);
  }
  for (const cidr of policy.blockedCidrs ?? []) {
    if (/^0\.0\.0\.0\/0$/.test(cidr)) issues.push("blockedCidrs cannot contain 0.0.0.0/0.");
  }
  return { ok: issues.length === 0, issues };
}

export const DEFAULT_EGRESS_POLICY: EgressPolicy = {
  defaultDeny: true,
  allowedHosts: ["registry.npmjs.org", "*.npmjs.org", "cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"],
  blockedCidrs: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "127.0.0.0/8", "::1/128", "fc00::/7", "fe80::/10"],
};
