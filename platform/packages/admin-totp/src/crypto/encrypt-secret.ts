import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getAdminTotpConfig, type AdminTotpConfig } from "../config";
import { TotpError } from "../errors";

export interface EncryptedSecret {
  ciphertext: string;
  nonce: string;
  keyId: string;
  algorithm: "aes-256-gcm";
}

function toByteaHex(value: Buffer | string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("\\x") || trimmed.startsWith("0x")) return `\\x${trimmed.slice(2)}`;
    return `\\x${Buffer.from(trimmed, "hex").toString("hex")}`;
  }
  return `\\x${value.toString("hex")}`;
}

function fromByteaHex(value: string): Buffer {
  const raw = value.startsWith("\\x") ? value.slice(2) : value.startsWith("0x") ? value.slice(2) : value;
  if (!/^[0-9a-fA-F]*$/.test(raw) || raw.length === 0 || raw.length % 2 !== 0) {
    throw new TotpError("DECRYPTION_FAILED", "Unable to decrypt TOTP secret.");
  }
  return Buffer.from(raw, "hex");
}

function resolveKey(options?: { config?: AdminTotpConfig; key?: Buffer }): { key: Buffer; keyId: string } {
  if (options?.key) {
    if (options.key.length !== 32) throw new TotpError("CONFIG_ERROR", "TOTP encryption key must be 32 bytes.");
    return { key: options.key, keyId: options.config?.keyId ?? "v1" };
  }
  const config = options?.config ?? getAdminTotpConfig();
  return { key: config.encryptionKey, keyId: config.keyId };
}

/** AES-256-GCM encrypt. AAD binds ciphertext to the enrollment identity. */
export function encryptSecret(
  plaintext: string,
  aad: string,
  options?: { config?: AdminTotpConfig; key?: Buffer },
): EncryptedSecret {
  const { key, keyId } = resolveKey(options);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: toByteaHex(Buffer.concat([encrypted, authTag])),
    nonce: toByteaHex(nonce),
    keyId,
    algorithm: "aes-256-gcm",
  };
}

export function decryptSecret(
  encrypted: { ciphertext: string; nonce: string; keyId?: string | null; algorithm?: string | null },
  aad: string,
  options?: { config?: AdminTotpConfig; key?: Buffer },
): string {
  try {
    const { key } = resolveKey(options);
    const nonce = fromByteaHex(encrypted.nonce);
    const payload = fromByteaHex(encrypted.ciphertext);
    if (nonce.length !== 12 || payload.length <= 16) {
      throw new TotpError("DECRYPTION_FAILED", "Unable to decrypt TOTP secret.");
    }
    const ciphertext = payload.subarray(0, payload.length - 16);
    const authTag = payload.subarray(payload.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch (error) {
    if (error instanceof TotpError) throw error;
    throw new TotpError("DECRYPTION_FAILED", "Unable to decrypt TOTP secret.");
  }
}

export function enrollmentAad(email: string, enrollmentId: string): string {
  return `${email.toLowerCase()}:${enrollmentId}`;
}
