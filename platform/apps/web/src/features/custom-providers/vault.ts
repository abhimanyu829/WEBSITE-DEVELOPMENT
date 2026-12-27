import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readEnv } from "@getlayers/shared/env";
import { AppError } from "@getlayers/shared";

const VAULT_PREFIX = "v1";
const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-authenticate",
  "te",
  "trailer",
  "upgrade",
  "cookie",
  "set-cookie",
  "origin",
  "referer",
]);

function getVaultKey(): Buffer {
  const raw = readEnv("CONNECTOR_VAULT_KEY")?.trim();
  if (!raw) {
    throw new AppError(
      "PROVIDER_NOT_CONFIGURED",
      "CONNECTOR_VAULT_KEY is not configured on the server. Set a 32-byte base64 key in .env to save encrypted provider credentials.",
      500,
    );
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new AppError(
      "PROVIDER_NOT_CONFIGURED",
      "CONNECTOR_VAULT_KEY must decode to exactly 32 bytes (AES-256-GCM).",
      500,
    );
  }
  return key;
}

function aadFor(providerKey: string, purpose: "api_key" | "headers"): Buffer {
  return Buffer.from(`custom_model_provider:${providerKey.toLowerCase()}:${purpose}`, "utf8");
}

export function encryptProviderSecret(plaintext: string, providerKey: string, purpose: "api_key" | "headers"): string {
  const key = getVaultKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aadFor(providerKey, purpose));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_PREFIX}.${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

export function decryptProviderSecret(envelope: string, providerKey: string, purpose: "api_key" | "headers"): string {
  const key = getVaultKey();
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== VAULT_PREFIX) {
    throw new AppError("PROVIDER_ERROR", "Encrypted provider credential format is invalid.", 500);
  }
  const iv = Buffer.from(parts[1]!, "base64");
  const tag = Buffer.from(parts[2]!, "base64");
  const ct = Buffer.from(parts[3]!, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aadFor(providerKey, purpose));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

export function maskKeyLast4(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (!trimmed) return "";
  return trimmed.length <= 4 ? "****" : trimmed.slice(-4);
}

export function sanitizeCustomHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 20) {
    throw new AppError("VALIDATION_ERROR", "At most 20 custom headers are allowed.", 400);
  }
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey ?? "").trim();
    const val = String(rawVal ?? "").trim();
    if (!key) continue;
    if (!/^[A-Za-z0-9-]+$/.test(key) || key.length > 80) {
      throw new AppError("VALIDATION_ERROR", `Invalid header name "${key}".`, 400);
    }
    if (FORBIDDEN_HEADER_NAMES.has(key.toLowerCase())) {
      throw new AppError("VALIDATION_ERROR", `Header "${key}" is not allowed.`, 400);
    }
    if (/[\r\n\0]/.test(val) || val.length > 4096) {
      throw new AppError("VALIDATION_ERROR", `Invalid value for header "${key}".`, 400);
    }
    if (!val) continue;
    out[key] = val;
  }
  return out;
}

export function decryptProviderHeaders(envelope: unknown, providerKey: string): Record<string, string> {
  if (typeof envelope !== "string" || !envelope.trim()) return {};
  try {
    const json = decryptProviderSecret(envelope, providerKey, "headers");
    return sanitizeCustomHeaders(JSON.parse(json));
  } catch {
    return {};
  }
}

export function decryptProviderApiKey(envelope: unknown, providerKey: string): string | null {
  if (typeof envelope !== "string" || !envelope.trim()) return null;
  try {
    const value = decryptProviderSecret(envelope, providerKey, "api_key").trim();
    return value || null;
  } catch {
    return null;
  }
}

