import { CloudflareClient } from "./client";

export type SecurityProfileKey = "basic-website" | "secure-application" | "high-traffic" | "api-service" | "media-heavy";

export interface CloudflareProfileDefinition {
  key: SecurityProfileKey;
  name: string;
  description: string;
  sslMode: "flexible" | "full" | "strict";
  cacheLevel: "bypass" | "basic" | "simplified" | "aggressive" | "standard";
  managedWaf: boolean;
  rateLimitPerMinute: number | null;
  securityLevel: "essentially_off" | "low" | "medium" | "high" | "under_attack";
  dnssec: boolean;
}

export const CLOUDFLARE_PROFILES: Record<SecurityProfileKey, CloudflareProfileDefinition> = {
  "basic-website": {
    key: "basic-website",
    name: "Basic website",
    description: "DNS + proxy + full (encrypted origin) SSL with standard caching.",
    sslMode: "full",
    cacheLevel: "standard",
    managedWaf: false,
    rateLimitPerMinute: null,
    securityLevel: "medium",
    dnssec: false,
  },
  "secure-application": {
    key: "secure-application",
    name: "Secure application",
    description: "Full strict SSL + managed WAF + DNSSEC.",
    sslMode: "strict",
    cacheLevel: "standard",
    managedWaf: true,
    rateLimitPerMinute: 600,
    securityLevel: "high",
    dnssec: true,
  },
  "high-traffic": {
    key: "high-traffic",
    name: "High-traffic website",
    description: "Aggressive cache + adaptive rate limiting + managed WAF.",
    sslMode: "strict",
    cacheLevel: "aggressive",
    managedWaf: true,
    rateLimitPerMinute: 3000,
    securityLevel: "high",
    dnssec: true,
  },
  "api-service": {
    key: "api-service",
    name: "API service",
    description: "Full strict SSL, bypass cache, rate limiting for API traffic.",
    sslMode: "strict",
    cacheLevel: "bypass",
    managedWaf: true,
    rateLimitPerMinute: 1200,
    securityLevel: "high",
    dnssec: false,
  },
  "media-heavy": {
    key: "media-heavy",
    name: "Media-heavy website",
    description: "Full strict SSL + aggressive media caching.",
    sslMode: "strict",
    cacheLevel: "aggressive",
    managedWaf: false,
    rateLimitPerMinute: null,
    securityLevel: "medium",
    dnssec: false,
  },
};

export interface AppliedProfileResult {
  profileKey: SecurityProfileKey;
  zoneId: string;
  applied: Array<{ step: string; ok: boolean; detail?: string }>;
  sslMode: string;
  cacheLevel: string;
}

/**
 * Applies a security profile through real Cloudflare API calls. Returns the
 * steps that actually succeeded; never claims success for skipped steps.
 */
export async function applyCloudflareProfile(client: CloudflareClient, zoneId: string, profileKey: SecurityProfileKey): Promise<AppliedProfileResult> {
  const profile = CLOUDFLARE_PROFILES[profileKey];
  const applied: Array<{ step: string; ok: boolean; detail?: string }> = [];
  const ssl = await client.setSslSetting(zoneId, profile.sslMode);
  applied.push({ step: "ssl_mode", ok: true, detail: String(ssl.value ?? profile.sslMode) });
  const cache = await client.setCacheLevel(zoneId, profile.cacheLevel);
  applied.push({ step: "cache_level", ok: true, detail: String(cache.value ?? profile.cacheLevel) });
  const security = await client.setSecurityLevel(zoneId, profile.securityLevel);
  applied.push({ step: "security_level", ok: true, detail: String(security.value ?? profile.securityLevel) });
  if (profile.managedWaf) {
    await client.enableManagedWaf(zoneId);
    applied.push({ step: "managed_waf", ok: true });
  }
  if (profile.rateLimitPerMinute !== null) {
    await client.setRateLimitRule(zoneId, profile.rateLimitPerMinute);
    applied.push({ step: "rate_limit", ok: true, detail: `${profile.rateLimitPerMinute}/min` });
  }
  if (profile.dnssec) {
    await client.setDnssec(zoneId, true);
    applied.push({ step: "dnssec", ok: true });
  }
  const freshSsl = await client.getSslSetting(zoneId);
  return { profileKey, zoneId, applied, sslMode: freshSsl, cacheLevel: profile.cacheLevel };
}
