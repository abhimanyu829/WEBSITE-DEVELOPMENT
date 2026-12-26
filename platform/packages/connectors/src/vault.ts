import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { rawEnv, readEnv } from "@getlayers/shared/env";
import { AppError } from "@getlayers/shared";

export interface EncryptedCredential {
  keyId: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  algorithm: "aes-256-gcm";
}

/**
 * AES-256-GCM credential vault. The key comes from CONNECTOR_VAULT_KEY
 * (base64 or hex, 32 bytes). Never falls back to a hardcoded key; missing or
 * weak keys fail closed. keyId allows rotation (CONNECTOR_VAULT_KEY_ID).
 */
export class ConnectorVault {
  private readonly key: Buffer;
  private readonly keyId: string;
  private readonly keyRing: Map<string, Buffer>;

  constructor(keySource?: string, keyId?: string, extraKeys?: Record<string, string>) {
    const raw = keySource ?? readEnv("CONNECTOR_VAULT_KEY");
    if (!raw) throw new AppError("CONNECTOR_NOT_CONFIGURED", "Credential vault key is not configured. Set CONNECTOR_VAULT_KEY.", 503);
    this.key = ConnectorVault.parseKey(raw);
    this.keyId = keyId ?? readEnv("CONNECTOR_VAULT_KEY_ID") ?? "v1";
    this.keyRing = new Map([[this.keyId, this.key]]);
    for (const [id, secret] of Object.entries(extraKeys ?? {})) {
      if (secret) this.keyRing.set(id, ConnectorVault.parseKey(secret));
    }
    if (!keySource) {
      for (const [envKey, versionKey] of Object.entries(rawEnv())) {
        const match = envKey.match(/^CONNECTOR_VAULT_KEY_V(\d+)$/);
        if (match && versionKey && !this.keyRing.has(`v${match[1]}`)) {
          this.keyRing.set(`v${match[1]}`, ConnectorVault.parseKey(versionKey));
        }
      }
    }
  }

  static parseKey(raw: string): Buffer {
    const trimmed = raw.trim();
    let key: Buffer;
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) key = Buffer.from(trimmed, "hex");
    else {
      try {
        key = Buffer.from(trimmed, "base64");
      } catch {
        key = Buffer.alloc(0);
      }
    }
    if (key.length !== 32) {
      throw new AppError("CONNECTOR_NOT_CONFIGURED", "CONNECTOR_VAULT_KEY must be 32 bytes encoded as base64 or 64 hex characters.", 503);
    }
    return key;
  }

  encrypt(plaintext: string, aad?: string): EncryptedCredential {
    if (!plaintext) throw new AppError("VALIDATION_ERROR", "Cannot encrypt an empty credential.", 400);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
      keyId: this.keyId,
      ciphertext: ciphertext.toString("base64"),
      iv: iv.toString("base64"),
      authTag: authTag.toString("base64"),
      algorithm: "aes-256-gcm",
    };
  }

  decrypt(record: EncryptedCredential, aad?: string): string {
    const decryptionKey = this.keyRing.get(record.keyId);
    if (!decryptionKey) {
      throw new AppError("CONNECTOR_AUTH_REQUIRED", `Credential was encrypted with key ${record.keyId}; rotate or reconnect with the current vault key.`, 401);
    }
    try {
      const decipher = createDecipheriv("aes-256-gcm", decryptionKey, Buffer.from(record.iv, "base64"));
      if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(Buffer.from(record.authTag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, "base64")), decipher.final()]).toString("utf8");
    } catch {
      throw new AppError("CONNECTOR_AUTH_REQUIRED", "Stored credential could not be decrypted. Reconnect this integration.", 401);
    }
  }

  static fingerprint(secret: string): string {
    return createHash("sha256").update(secret).digest("hex").slice(0, 16);
  }
}
