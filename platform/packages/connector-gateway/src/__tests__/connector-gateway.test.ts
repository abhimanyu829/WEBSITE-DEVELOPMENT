import { beforeAll, describe, expect, it } from "vitest";
import {
  catalogEntryView,
  decryptVaultValue,
  encryptVaultValue,
  resolveVaultKey,
  vaultAad,
} from "../index";

beforeAll(() => {
  process.env.CONNECTOR_VAULT_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.CONNECTOR_VAULT_KEY_V2 = Buffer.alloc(32, 8).toString("base64");
});

describe("Phase 38 connector gateway purity", () => {
  it("encrypts and decrypts with AES-256-GCM and AAD binding", () => {
    const material = resolveVaultKey(1);
    const aad = vaultAad({ orgId: "org-1", service: "stripe", alias: "billing", recordId: "rec-1", credentialType: "api_key", keyVersion: 1 });
    const encrypted = encryptVaultValue('{"apiKey":"sk_test_1234567890"}', aad, material.key);
    expect(encrypted.ciphertext).not.toContain("sk_test");
    expect(encrypted.nonce).toBeTruthy();
    expect(encrypted.authTag).toBeTruthy();
    const decrypted = decryptVaultValue(encrypted, aad, resolveVaultKey(1).key);
    expect(decrypted).toContain("sk_test_1234567890");
    const wrongAad = vaultAad({ orgId: "org-1", service: "stripe", alias: "other", recordId: "rec-1", credentialType: "api_key", keyVersion: 1 });
    expect(() => decryptVaultValue(encrypted, wrongAad, resolveVaultKey(1).key)).toThrow();
    const crossOrgAad = vaultAad({ orgId: "org-2", service: "stripe", alias: "billing", recordId: "rec-1", credentialType: "api_key", keyVersion: 1 });
    expect(() => decryptVaultValue(encrypted, crossOrgAad, resolveVaultKey(1).key)).toThrow();
    expect(() => decryptVaultValue({ ...encrypted, ciphertext: `${encrypted.ciphertext.slice(0, -2)}AA` }, aad, resolveVaultKey(1).key)).toThrow();
  });

  it("derives distinct per-version keys and exposes only an opaque key identifier", () => {
    const v1 = resolveVaultKey(1);
    const v2 = resolveVaultKey(2);
    expect(v1.key.equals(v2.key)).toBe(false);
    expect(v1.keyId).not.toBe(v2.keyId);
    expect(v1.keyId).not.toContain(v1.key.toString("base64"));
  });

  it("advertises available only when an adapter with documented operations exists", () => {
    const comingSoon = catalogEntryView({ service_key: "notion", name: "Notion", kind: "app", status: "available", adapter_available: true, required_feature_key: "studio.connector.app" });
    expect(comingSoon.status).toBe("coming_soon");
    expect(comingSoon.connectable).toBe(false);
    const stripe = catalogEntryView({ service_key: "stripe", name: "Stripe", kind: "app", status: "available", adapter_available: true, required_feature_key: "studio.connector.app" });
    expect(stripe.status).toBe("available");
    expect(stripe.connectable).toBe(true);
    expect(stripe.operations.length).toBeGreaterThanOrEqual(2);
  });
});
