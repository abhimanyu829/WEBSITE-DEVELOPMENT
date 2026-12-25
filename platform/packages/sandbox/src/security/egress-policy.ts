export interface EgressPolicy {
  defaultDeny: boolean;
  allowedHosts: string[];
  blockedCidrs?: string[];
}

export interface EgressValidation {
  ok: boolean;
  issues: string[];
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^\[?f[cd][0-9a-f]{2}:/i,
  /^\[?fe80:/i,
  /metadata\.google\.internal/i,
  /instance-data/i,
];

function parseHostLiteral(raw: string): { host: string; port: string | null } | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end < 0) return null;
    const host = trimmed.slice(1, end);
    const rest = trimmed.slice(end + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return null;
    return { host, port: rest ? rest.slice(1) : null };
  }
  const colonCount = (trimmed.match(/:/g) ?? []).length;
  if (colonCount === 1) {
    const [host, port] = trimmed.split(":");
    if (!host || !port || !/^\d{1,5}$/.test(port)) return null;
    return { host, port };
  }
  if (colonCount > 1) return { host: trimmed, port: null };
  return { host: trimmed, port: null };
}

function parseIpv4(host: string): [number, number, number, number] | null {
  if (/^0x[0-9a-f]+$/i.test(host) || /^\d+$/.test(host)) return null; // ambiguous numeric forms rejected elsewhere
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number) as [number, number, number, number];
  if (nums.some((n) => n > 255)) return null;
  return nums;
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function embeddedIpv4FromIpv6(host: string): [number, number, number, number] | null {
  const dotted = host.match(/^(?:::ffff:|::)(?:0:)*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (dotted) return [Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4])];
  const hex = host.match(/^(?:::ffff:|::)(?:0:)*([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff];
  }
  return null;
}

function isBlockedHostName(host: string): boolean {
  const normalized = host.replace(/\.+$/, "");
  if (!normalized) return true;
  if (normalized === "localhost" || normalized.endsWith(".localhost") || normalized.endsWith(".local") || normalized.endsWith(".internal")) return true;
  if (normalized === "metadata.google.internal") return true;
  const ipv4 = parseIpv4(normalized);
  if (ipv4) return isBlockedIpv4(ipv4);
  if (/^0x[0-9a-f]+$/i.test(normalized) || /^\d+$/.test(normalized)) return true;
  if (normalized.includes(":")) {
    if (normalized === "::1" || normalized === "::") return true;
    const mapped = embeddedIpv4FromIpv6(normalized);
    if (mapped && isBlockedIpv4(mapped)) return true;
    if (/^(fc|fd|fe80|ff)/i.test(normalized)) return true;
    if (/^(2001:db8|2001:10|2001:2|64:ff9b|100::|2002:)/i.test(normalized)) return true;
    return !/^[23][0-9a-f]{3}:/i.test(normalized);
  }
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
