import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { CLOUDFLARE_PROFILES, CloudflareClient, applyCloudflareProfile, type SecurityProfileKey } from "@getlayers/cloudflare";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { checkFeature } from "@/features/entitlements/engine";

function providerError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : "Cloudflare request failed.";
  return new AppError("PROVIDER_ERROR", message, 502);
}

export async function listCloudflareOverview(orgId: string): Promise<{
  profiles: Array<Record<string, unknown>>;
  configurations: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  analytics: Array<Record<string, unknown>>;
  configured: boolean;
}> {
  await ensureExtensionSeed();
  const store = getStore();
  const [profiles, configurations, events, analytics] = await Promise.all([
    store.list<Record<string, unknown>>("cloudflare_profiles", { active: true }, { limit: 50 }),
    store.list<Record<string, unknown>>("cloudflare_configurations", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 50 }),
    store.list<Record<string, unknown>>("cloudflare_security_events", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
    store.list<Record<string, unknown>>("cloudflare_analytics", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 100 }),
  ]);
  let configured = false;
  try {
    new CloudflareClient();
    configured = true;
  } catch {
    configured = false;
  }
  return {
    profiles: profiles.length > 0 ? profiles : Object.values(CLOUDFLARE_PROFILES).map((p) => ({ key: p.key, name: p.name, description: p.description, config: p })),
    configurations,
    events,
    analytics,
    configured,
  };
}

function normalizeCloudflareDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

export async function connectCloudflareZone(input: { orgId: string; userId: string | null; domainId?: string | null; zoneId?: string | null; domain?: string | null }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  await checkFeature({ orgId: input.orgId, featureKey: "cloudflare_security", userId: input.userId });
  const store = getStore();
  if (!input.domainId) {
    throw new AppError("VALIDATION_ERROR", "A verified domainId owned by this workspace is required.", 400);
  }
  const registered = await store.getOne<Record<string, unknown>>("registered_domains", { id: input.domainId, org_id: input.orgId });
  if (!registered) throw new AppError("NOT_FOUND", "Registered domain not found for this workspace.", 404);
  const verification = await store.getOne<Record<string, unknown>>("domain_verification_records", {
    domain_id: registered.id,
    org_id: input.orgId,
    status: "verified",
  });
  if (!verification) throw new AppError("FORBIDDEN", "The domain must be ownership-verified before connecting Cloudflare.", 403);
  const verifiedDomain = normalizeCloudflareDomain(String(registered.domain));
  if (!verifiedDomain) throw new AppError("VALIDATION_ERROR", "Registered domain is invalid.", 400);
  if (input.domain && normalizeCloudflareDomain(input.domain) !== verifiedDomain) {
    throw new AppError("VALIDATION_ERROR", "The requested domain does not match the verified domain.", 400);
  }
  try {
    const client = new CloudflareClient();
    await client.verifyToken();
    const zone = await client.findZoneByName(verifiedDomain);
    if (!zone || normalizeCloudflareDomain(zone.name) !== verifiedDomain) {
      throw new AppError("NOT_FOUND", "Cloudflare zone not found for this verified domain.", 404);
    }
    const zoneId = zone.id;
    if (input.zoneId && String(input.zoneId) !== String(zoneId)) {
      throw new AppError("FORBIDDEN", "The supplied zone id does not match this workspace's verified domain.", 403);
    }
    const existingZone = await store.getOne<Record<string, unknown>>("cloudflare_configurations", { zone_id: zoneId });
    if (existingZone && (String(existingZone.org_id) !== input.orgId || String(existingZone.domain_id) !== String(registered.id))) {
      throw new AppError("CONFLICT", "This Cloudflare zone is already connected to another workspace/domain.", 409);
    }
    const zoneName = zone.name;
    const sslMode = await client.getSslSetting(zoneId);
    const config = await store.insertRow("cloudflare_configurations", {
      org_id: input.orgId,
      domain_id: String(registered.id),
      zone_id: zoneId,
      ssl_mode: sslMode,
      proxy_enabled: true,
      cache_rules: null,
      waf_rules: null,
      rate_limits: null,
      dnssec_enabled: false,
      profile_key: null,
      status: "active",
      last_synced_at: new Date().toISOString(),
      metadata: { zoneName, verifiedAt: new Date().toISOString() },
    });
    await store.insertRow("cloudflare_security_events", {
      org_id: input.orgId,
      domain_id: input.domainId ?? null,
      event_type: "zone_connected",
      action: "read",
      source_ip: null,
      path: null,
      detail: { zoneId, zoneName, sslMode },
      occurred_at: new Date().toISOString(),
    });
    await store.writeAudit({
      org_id: input.orgId,
      actor_user_id: input.userId,
      action: "cloudflare.zone_connected",
      resource_type: "cloudflare_configuration",
      resource_id: String(config.id),
      metadata: { zoneId, zoneName, sslMode },
    });
    return config;
  } catch (error) {
    throw providerError(error);
  }
}

export async function applyCloudflareSecurityProfile(input: { orgId: string; userId: string | null; configurationId: string; profileKey: string }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  await checkFeature({ orgId: input.orgId, featureKey: "cloudflare_security", userId: input.userId });
  const profile = CLOUDFLARE_PROFILES[input.profileKey as SecurityProfileKey];
  if (!profile) throw new AppError("VALIDATION_ERROR", "Unknown Cloudflare security profile.", 400);
  const store = getStore();
  const config = await store.getOne<Record<string, unknown>>("cloudflare_configurations", { id: input.configurationId, org_id: input.orgId });
  if (!config) throw new AppError("NOT_FOUND", "Cloudflare configuration not found.", 404);
  const zoneId = String(config.zone_id ?? "");
  if (!zoneId) throw new AppError("VALIDATION_ERROR", "Cloudflare configuration has no zone id.", 400);
  try {
    const client = new CloudflareClient();
    const applied = await applyCloudflareProfile(client, zoneId, profile.key);
    const updated = await store.updateRows("cloudflare_configurations", { id: input.configurationId }, {
      profile_key: profile.key,
      ssl_mode: applied.sslMode,
      status: "active",
      cache_rules: { cacheLevel: applied.cacheLevel },
      waf_rules: { managedWaf: profile.managedWaf, securityLevel: profile.securityLevel },
      rate_limits: profile.rateLimitPerMinute !== null ? { requestsPerMinute: profile.rateLimitPerMinute } : null,
      dnssec_enabled: profile.dnssec,
      last_synced_at: new Date().toISOString(),
      metadata: { applied: applied.applied, appliedAt: new Date().toISOString(), appliedBy: input.userId },
    });
    await store.insertRow("cloudflare_security_events", {
      org_id: input.orgId,
      domain_id: config.domain_id ?? null,
      event_type: "profile_applied",
      action: "update",
      source_ip: null,
      path: null,
      detail: { profileKey: profile.key, zoneId, sslMode: applied.sslMode, steps: applied.applied },
      occurred_at: new Date().toISOString(),
    });
    await store.writeAudit({
      org_id: input.orgId,
      actor_user_id: input.userId,
      action: "cloudflare.profile_applied",
      resource_type: "cloudflare_configuration",
      resource_id: input.configurationId,
      metadata: { profileKey: profile.key, zoneId, sslMode: applied.sslMode },
    });
    return updated[0] ?? config;
  } catch (error) {
    throw providerError(error);
  }
}

/** Reads fresh SSL state from Cloudflare; never assumes active. */
export async function syncCloudflareConfiguration(input: { orgId: string; configurationId: string; userId: string | null }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  await checkFeature({ orgId: input.orgId, featureKey: "cloudflare_security", userId: input.userId });
  const store = getStore();
  const config = await store.getOne<Record<string, unknown>>("cloudflare_configurations", { id: input.configurationId, org_id: input.orgId });
  if (!config) throw new AppError("NOT_FOUND", "Cloudflare configuration not found.", 404);
  try {
    const client = new CloudflareClient();
    const zoneId = String(config.zone_id ?? "");
    const sslMode = await client.getSslSetting(zoneId);
    const analytics = await client.getAnalytics(zoneId);
    const updated = await store.updateRows("cloudflare_configurations", { id: input.configurationId }, { ssl_mode: sslMode, last_synced_at: new Date().toISOString() });
    await store.insertRow("cloudflare_analytics", {
      org_id: input.orgId,
      configuration_id: input.configurationId,
      domain_id: config.domain_id ?? null,
      zone_id: zoneId,
      requests: analytics.requests,
      threats: analytics.threats,
      bandwidth_bytes: analytics.bandwidthBytes,
      cache_hit_ratio: analytics.cacheHitRatio,
      recorded_at: new Date().toISOString(),
      metadata: { sslMode },
    });
    await store.insertRow("cloudflare_security_events", {
      org_id: input.orgId,
      domain_id: config.domain_id ?? null,
      event_type: "ssl_synced",
      action: "read",
      source_ip: null,
      path: null,
      detail: { zoneId, sslMode, requests: analytics.requests, threats: analytics.threats },
      occurred_at: new Date().toISOString(),
    });
    return updated[0] ?? config;
  } catch (error) {
    throw providerError(error);
  }
}
