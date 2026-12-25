import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { ConnectorVault } from "../vault";
import { verifyConnectorWebhook } from "../security";
import { CONNECTOR_CATALOG, ACTIVE_CONNECTOR_KEYS, getAdapter } from "../index";

const KEY = Buffer.alloc(32, 7).toString("base64");

describe("connector vault", () => {
  it("encrypts with AES-256-GCM, uses a fresh IV per encryption and authenticates ciphertext", () => {
    const vault = new ConnectorVault(KEY, "v1");
    const first = vault.encrypt(JSON.stringify({ apiKey: "ghp_secret_value" }));
    const second = vault.encrypt(JSON.stringify({ apiKey: "ghp_secret_value" }));
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toContain("ghp_secret_value");
    expect(vault.decrypt({ ...first, algorithm: "aes-256-gcm" })).toContain("ghp_secret_value");
    expect(() => vault.decrypt({ ...first, ciphertext: second.ciphertext, algorithm: "aes-256-gcm" })).toThrow();
    expect(() => new ConnectorVault("", "v1")).toThrow(/CONNECTOR_VAULT_KEY|not configured/i);
  });
});

describe("connector webhook verification fails closed", () => {
  it("verifies GitHub HMAC signatures over the raw body and rejects tampering or missing secret", () => {
    const secret = "whsec_test_github";
    const body = JSON.stringify({ action: "opened" });
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(verifyConnectorWebhook({ provider: "github", rawBody: body, signature, secret })).toBe(true);
    expect(verifyConnectorWebhook({ provider: "github", rawBody: body + " ", signature, secret })).toBe(false);
    expect(verifyConnectorWebhook({ provider: "github", rawBody: body, signature, secret: "" })).toBe(false);
    expect(verifyConnectorWebhook({ provider: "github", rawBody: body, signature: null, secret })).toBe(false);
  });

  it("verifies Stripe timestamped signatures and rejects stale timestamps", () => {
    const secret = "whsec_test_stripe";
    const body = JSON.stringify({ id: "evt_1" });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
    expect(verifyConnectorWebhook({ provider: "stripe", rawBody: body, signature: `t=${t},v1=${v1}`, secret })).toBe(true);
    expect(verifyConnectorWebhook({ provider: "stripe", rawBody: body, signature: `t=${t - 600},v1=${v1}`, secret })).toBe(false);
    expect(verifyConnectorWebhook({ provider: "stripe", rawBody: body, signature: "t=bad", secret })).toBe(false);
  });
});

describe("connector catalog truthfulness", () => {
  it("marks providers active only when an adapter implements actions, others coming soon", () => {
    for (const key of ACTIVE_CONNECTOR_KEYS) {
      const adapter = getAdapter(key);
      expect(adapter).toBeTruthy();
      expect(adapter!.actions.length).toBeGreaterThan(0);
      expect(adapter!.metadata.status).toBe("active");
    }
    for (const provider of CONNECTOR_CATALOG) {
      if (provider.status === "active") {
        expect((ACTIVE_CONNECTOR_KEYS as readonly string[]).includes(provider.key)).toBe(true);
      } else {
        expect(getAdapter(provider.key)?.actions?.length ?? 0).toBe(0);
        expect(provider.status).toBe("coming_soon");
      }
    }
  });
});
