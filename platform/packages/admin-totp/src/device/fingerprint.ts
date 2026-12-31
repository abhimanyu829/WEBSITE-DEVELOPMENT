/**
 * Browser-side device fingerprint helper (no Node imports so it is safe to
 * bundle into client components). Combines stable browser signals into a
 * SHA-256 hex string. No canvas/WebGL fingerprinting is used.
 */
export async function computeDeviceFingerprint(): Promise<string> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const scr = typeof screen !== "undefined" ? screen : undefined;
  const components = [
    nav?.userAgent ?? "",
    scr ? `${scr.width}x${scr.height}x${scr.colorDepth}` : "",
    String(new Date().getTimezoneOffset()),
    nav?.language ?? "",
    typeof nav?.hardwareConcurrency === "number" ? String(nav.hardwareConcurrency) : "",
    typeof (nav as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory === "number"
      ? String((nav as Navigator & { deviceMemory?: number }).deviceMemory)
      : "",
  ];
  const input = components.join("|");
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const data = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic non-crypto fallback only for environments without WebCrypto.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const out: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    out.push((h1 >>> 0).toString(16).padStart(8, "0"));
    out.push((h2 >>> 0).toString(16).padStart(8, "0"));
  }
  return out.join("").slice(0, 64);
}
