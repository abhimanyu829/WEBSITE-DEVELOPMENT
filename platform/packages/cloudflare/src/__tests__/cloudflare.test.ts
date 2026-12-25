import { describe, expect, it } from "vitest";
import { CLOUDFLARE_PROFILES, CloudflareClient, applyCloudflareProfile } from "../index";

function fakeFetch(handler: (url: string, init: RequestInit) => { status?: number; body: unknown }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const result = handler(String(input), init ?? {});
    return new Response(JSON.stringify(result.body), { status: result.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

describe("Cloudflare security profiles", () => {
  it("applies profile settings through real Cloudflare endpoints and never uses bot_fight_mode", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = fakeFetch((url, init) => {
      calls.push({ url, body: String(init.body ?? "") });
      if (url.endsWith("/settings/ssl")) return { body: { success: true, result: { value: "strict" } } };
      return { body: { success: true, result: { value: "ok" } } };
    });
    const client = new CloudflareClient("test-token", fetchImpl);
    const profile = CLOUDFLARE_PROFILES["secure-application"];
    const result = await applyCloudflareProfile(client, "zone_123", profile.key);
    expect(result.profileKey).toBe(profile.key);
    expect(result.applied.map((step) => step.step)).toEqual(expect.arrayContaining(["ssl_mode", "cache_level", "security_level", "managed_waf", "rate_limit", "dnssec"]));
    const serialized = JSON.stringify(calls);
    expect(serialized).toContain("security_level");
    expect(serialized).toContain("high");
    expect(serialized).not.toContain("bot_fight");
    expect(calls.some((call) => call.url.includes("/zones/zone_123/settings/security_level"))).toBe(true);
  });

  it("fails closed without an API token and surfaces provider errors", async () => {
    expect(() => new CloudflareClient()).toThrow(/CLOUDFLARE_API_TOKEN|not configured/i);
    const fetchImpl = fakeFetch(() => ({ status: 403, body: { success: false, errors: [{ message: "bad token" }] } }));
    const client = new CloudflareClient("test-token", fetchImpl);
    await expect(client.verifyToken()).rejects.toMatchObject({ code: "CONNECTOR_AUTH_REQUIRED" });
  });
});
