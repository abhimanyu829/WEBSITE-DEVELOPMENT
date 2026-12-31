import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Base32 characters minus ambiguous characters (0/O/1/I/L/U).
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ234567";
const CODE_LENGTH = 8;

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  return normalized.length === CODE_LENGTH ? `${normalized.slice(0, 4)}-${normalized.slice(4)}` : normalized;
}

function generateOneCode(): string {
  let raw = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    raw += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)];
  }
  return formatRecoveryCode(raw);
}

export function generateRecoveryCodes(count = 10): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  while (codes.length < count) {
    const code = generateOneCode();
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  return codes;
}

export function hashRecoveryCode(code: string, salt = randomBytes(16).toString("hex")): string {
  const hash = createHash("sha256").update(`${salt}:${normalizeRecoveryCode(code)}`, "utf8").digest("hex");
  return `${salt}:${hash}`;
}

export function verifyRecoveryCode(code: string, storedHash: string): boolean {
  const separator = storedHash.indexOf(":");
  if (separator <= 0) return false;
  const salt = storedHash.slice(0, separator);
  const expected = storedHash.slice(separator + 1);
  const actual = createHash("sha256").update(`${salt}:${normalizeRecoveryCode(code)}`, "utf8").digest("hex");
  if (expected.length !== actual.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
  } catch {
    return false;
  }
}
