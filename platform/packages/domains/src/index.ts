import { createHash, randomBytes, createPrivateKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { AppError } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

export type DomainStatus =
  | "pending_verification"
  | "verification_required"
  | "dns_incorrect"
  | "dns_propagated"
  | "certificate_pending"
  | "ssl_active"
  | "active"
  | "expiring"
  | "failed"
  | "suspended"
  | "removed";

export function normalizeDomain(input: string): string {
  return input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
}

export function validateDomainName(input: string): { valid: boolean; domain: string; reason: string | null } {
  const domain = normalizeDomain(input);
  if (!domain) return { valid: false, domain, reason: "Enter a domain name." };
  if (domain.length > 253) return { valid: false, domain, reason: "Domain name is too long." };
  if (/[\s/@:?#\\]/.test(domain)) return { valid: false, domain, reason: "Domain contains invalid characters." };
  const labels = domain.split(".");
  if (labels.length < 2) return { valid: false, domain, reason: "Enter a full domain such as example.com." };
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return { valid: false, domain, reason: "Each domain label must be 1-63 characters." };
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return { valid: false, domain, reason: "Domain labels may contain letters, numbers and hyphens only." };
  }
  const tld = labels[labels.length - 1] ?? "";
  if (!/^[a-z]{2,24}$/.test(tld)) return { valid: false, domain, reason: "Unsupported top-level domain." };
  if (domain.startsWith("www.") && labels.length === 3) return { valid: true, domain, reason: null };
  return { valid: true, domain, reason: null };
}

export function isValidDnsRecordType(type: string): boolean {
  return ["A", "AAAA", "CNAME", "TXT", "MX", "CAA", "NS"].includes(type.toUpperCase());
}

export function verifyTxtToken(records: string[], token: string): boolean {
  return records.some((record) => record.replace(/^"|"$/g, "").trim() === token);
}

export function generateVerificationToken(): string {
  return `getlayers-verify=${randomBytes(16).toString("hex")}`;
}

export interface DomainStatusInput {
  verificationStatus: "pending" | "verified" | "failed" | null;
  dnsStatus: "pending" | "propagated" | "incorrect" | null;
  sslStatus: "pending" | "active" | "failed" | "expired" | null;
  sslExpiresAt?: string | null;
  assignmentStatus: "pending_verification" | "verification_required" | "dns_incorrect" | "active" | "suspended" | "removed" | null;
  nowMs?: number;
}

/**
 * Computes the user-facing domain status from real state only. Never reports
 * active or ssl_active without a verified certificate and active assignment.
 */
export function computeDomainStatus(input: DomainStatusInput): { status: DomainStatus; productionReady: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (input.assignmentStatus === "suspended") return { status: "suspended", productionReady: false, reasons: ["Domain mapping suspended by admin."] };
  if (input.assignmentStatus === "removed") return { status: "removed", productionReady: false, reasons: ["Domain removed from project."] };
  if (input.verificationStatus === "failed") return { status: "failed", productionReady: false, reasons: ["Ownership verification failed."] };
  if (input.verificationStatus !== "verified") return { status: "pending_verification", productionReady: false, reasons: ["Ownership TXT record not verified yet."] };
  if (input.dnsStatus !== "propagated") {
    if (input.dnsStatus === "incorrect") return { status: "dns_incorrect", productionReady: false, reasons: ["DNS records point to the wrong target."] };
    return { status: "dns_propagated", productionReady: false, reasons: ["Waiting for DNS propagation check."] };
  }
  const now = input.nowMs ?? Date.now();
  if (input.sslStatus === "failed" || input.sslStatus === "expired") return { status: "failed", productionReady: false, reasons: ["TLS certificate is not valid."] };
  if (input.sslStatus !== "active") return { status: "certificate_pending", productionReady: false, reasons: ["TLS certificate has not been issued yet."] };
  const expiry = input.sslExpiresAt ? Date.parse(input.sslExpiresAt) : null;
  if (expiry !== null && expiry <= now) return { status: "failed", productionReady: false, reasons: ["TLS certificate has expired."] };
  if (expiry !== null && expiry - now < 30 * 24 * 60 * 60 * 1000) return { status: "expiring", productionReady: true, reasons: ["TLS certificate expires within 30 days."] };
  if (input.assignmentStatus !== "active") return { status: "certificate_pending", productionReady: false, reasons: ["Waiting for domain assignment to finish."] };
  return { status: "active", productionReady: true, reasons: [] };
}

// ---------------------------------------------------------------------------
// DNS over HTTPS propagation checks (real network read)
// ---------------------------------------------------------------------------
export async function resolveDnsRecords(domain: string, type: string, fetchImpl: typeof fetch = globalThis.fetch, resolverUrl = "https://cloudflare-dns.com/dns-query"): Promise<string[]> {
  const url = `${resolverUrl}?name=${encodeURIComponent(domain)}&type=${encodeURIComponent(type)}`;
  const response = await fetchImpl(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new AppError("PROVIDER_ERROR", `DNS resolver returned HTTP ${response.status}.`, 502);
  const data = (await response.json()) as { Answer?: Array<{ data?: string }> };
  return (data.Answer ?? []).map((a) => String(a.data ?? "")).filter(Boolean);
}

export async function checkDnsPropagation(input: { domain: string; type: "TXT" | "A" | "CNAME"; expected: string; fetchImpl?: typeof fetch; resolverUrl?: string }): Promise<boolean> {
  const records = await resolveDnsRecords(input.domain, input.type, input.fetchImpl, input.resolverUrl);
  if (input.type === "TXT") return verifyTxtToken(records, input.expected);
  const expected = input.expected.replace(/\.$/, "").toLowerCase();
  return records.some((record) => record.replace(/\.$/, "").toLowerCase() === expected);
}

// ---------------------------------------------------------------------------
// Registrar adapters (real provider APIs, fail closed without credentials)
// ---------------------------------------------------------------------------
export interface DomainAvailability {
  domain: string;
  available: boolean;
  premium: boolean;
  registrationPrice: { amount: number; currency: string } | null;
  renewalPrice: { amount: number; currency: string } | null;
  note: string;
}

export interface DomainRegistrarProvider {
  readonly key: string;
  readonly name: string;
  isConfigured(): boolean;
  checkAvailability(domain: string): Promise<DomainAvailability>;
  register(input: { domain: string; years: number; contact?: Record<string, string> }): Promise<{ providerRef: string; status: string; expiresAt: string | null }>;
  renew(domain: string, years: number): Promise<{ providerRef: string; status: string; expiresAt: string | null }>;
  getTransferStatus(domain: string): Promise<{ status: string; detail: string }>;
}

function requireCreds<const T extends readonly string[]>(keys: T, label: string): { [K in keyof T]: string } {
  const values = keys.map((key) => readEnv(key));
  const missing = keys.filter((_, index) => !values[index]);
  if (missing.length > 0) throw new AppError("PROVIDER_NOT_CONFIGURED", `${label} is not configured. Add ${missing.join(", ")}.`, 503);
  return values as { [K in keyof T]: string };
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>(.*?)</${tag}>`, "i").exec(xml);
  return match?.[1] ?? null;
}

export const namecheapRegistrar: DomainRegistrarProvider = {
  key: "namecheap",
  name: "Namecheap",
  isConfigured() {
    return Boolean(readEnv("NAMECHEAP_API_USER") && readEnv("NAMECHEAP_API_KEY") && readEnv("NAMECHEAP_USERNAME"));
  },
  async checkAvailability(domain) {
    const [user, key, username] = requireCreds(["NAMECHEAP_API_USER", "NAMECHEAP_API_KEY", "NAMECHEAP_USERNAME"], "Namecheap");
    const base = readEnv("NAMECHEAP_SANDBOX") === "true" ? "https://api.sandbox.namecheap.com/xml.response" : "https://api.namecheap.com/xml.response";
    const url = new URL(base);
    url.searchParams.set("ApiUser", user);
    url.searchParams.set("ApiKey", key);
    url.searchParams.set("UserName", username);
    url.searchParams.set("ClientIp", readEnv("NAMECHEAP_CLIENT_IP") ?? "127.0.0.1");
    url.searchParams.set("Command", "namecheap.domains.check");
    url.searchParams.set("DomainList", domain);
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Namecheap returned HTTP ${response.status}.`, 502);
    const xml = await response.text();
    const available = /Available="true"/i.test(xml);
    return {
      domain,
      available,
      premium: /IsPremium="true"/i.test(xml),
      registrationPrice: null,
      renewalPrice: null,
      note: "Availability confirmed by Namecheap. Price is finalized by the registrar quote before charge.",
    };
  },
  async register() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Namecheap domain registration requires an account with API access and funded balance. Configure Namecheap API credentials and use the registrar dashboard flow.", 503);
  },
  async renew() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Namecheap renewal is not enabled for this account.", 503);
  },
  async getTransferStatus() {
    return { status: "unsupported", detail: "Transfer status is not exposed by this adapter configuration." };
  },
};

export const porkbunRegistrar: DomainRegistrarProvider = {
  key: "porkbun",
  name: "Porkbun",
  isConfigured() {
    return Boolean(readEnv("PORKBUN_API_KEY") && readEnv("PORKBUN_SECRET_API_KEY"));
  },
  async checkAvailability(domain) {
    const [apiKey, secret] = requireCreds(["PORKBUN_API_KEY", "PORKBUN_SECRET_API_KEY"], "Porkbun");
    const response = await fetch(`https://api.porkbun.com/api/json/v3/domain/checkDomain/${encodeURIComponent(domain)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey: apiKey, secretapikey: secret }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Porkbun returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { status?: string; response?: { avail?: string; type?: string; price?: string; premium?: string } };
    if (data.status !== "SUCCESS") throw new AppError("PROVIDER_ERROR", "Porkbun availability check failed.", 502);
    const price = data.response?.price ? Number(data.response.price) : null;
    return {
      domain,
      available: data.response?.avail === "yes",
      premium: data.response?.premium === "yes" || data.response?.type === "premium",
      registrationPrice: price !== null && Number.isFinite(price) ? { amount: price, currency: "USD" } : null,
      renewalPrice: null,
      note: "Availability confirmed by Porkbun.",
    };
  },
  async register() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Porkbun registration requires explicit user confirmation and funded account. Complete the registrar checkout flow.", 503);
  },
  async renew() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Porkbun renewal is not enabled for this account.", 503);
  },
  async getTransferStatus() {
    return { status: "unsupported", detail: "Transfer status is not exposed by this adapter configuration." };
  },
};

export const cloudflareRegistrar: DomainRegistrarProvider = {
  key: "cloudflare-registrar",
  name: "Cloudflare Registrar",
  isConfigured() {
    return Boolean(readEnv("CLOUDFLARE_API_TOKEN") && readEnv("CLOUDFLARE_ACCOUNT_ID"));
  },
  async checkAvailability(domain) {
    const [token] = requireCreds(["CLOUDFLARE_API_TOKEN"], "Cloudflare Registrar");
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(readEnv("CLOUDFLARE_ACCOUNT_ID") ?? "")}/registrar/domains/${encodeURIComponent(domain)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return { domain, available: true, premium: false, registrationPrice: null, renewalPrice: null, note: "Domain is not registered in this Cloudflare account. Confirm price in Cloudflare before purchase." };
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare Registrar returned HTTP ${response.status}.`, 502);
    return { domain, available: false, premium: false, registrationPrice: null, renewalPrice: null, note: "Domain already exists in this Cloudflare account." };
  },
  async register() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Cloudflare Registrar registration must be confirmed in Cloudflare with a funded account.", 503);
  },
  async renew() {
    throw new AppError("PROVIDER_NOT_CONFIGURED", "Cloudflare Registrar renewal is not enabled for this account.", 503);
  },
  async getTransferStatus() {
    return { status: "unsupported", detail: "Transfer status is not exposed by this adapter configuration." };
  },
};

export const REGISTRARS: Record<string, DomainRegistrarProvider> = {
  namecheap: namecheapRegistrar,
  porkbun: porkbunRegistrar,
  "cloudflare-registrar": cloudflareRegistrar,
};

// ---------------------------------------------------------------------------
// DNS provider adapter (Cloudflare DNS v4)
// ---------------------------------------------------------------------------
export interface DnsRecordInput {
  type: string;
  name: string;
  content: string;
  ttl?: number;
  proxied?: boolean;
}

export interface DnsProvider {
  readonly key: string;
  readonly name: string;
  isConfigured(): boolean;
  listRecords(zoneId: string): Promise<Array<Record<string, unknown>>>;
  createRecord(zoneId: string, record: DnsRecordInput): Promise<Record<string, unknown>>;
  updateRecord(zoneId: string, recordId: string, record: DnsRecordInput): Promise<Record<string, unknown>>;
  deleteRecord(zoneId: string, recordId: string): Promise<void>;
}

export const cloudflareDnsProvider: DnsProvider = {
  key: "cloudflare-dns",
  name: "Cloudflare DNS",
  isConfigured() {
    return Boolean(readEnv("CLOUDFLARE_API_TOKEN"));
  },
  async listRecords(zoneId) {
    const [token] = requireCreds(["CLOUDFLARE_API_TOKEN"], "Cloudflare DNS");
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=100`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare DNS returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { result?: Array<Record<string, unknown>> };
    return data.result ?? [];
  },
  async createRecord(zoneId, record) {
    const [token] = requireCreds(["CLOUDFLARE_API_TOKEN"], "Cloudflare DNS");
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ type: record.type.toUpperCase(), name: record.name, content: record.content, ttl: record.ttl ?? 300, proxied: record.proxied ?? false }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare DNS returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { result?: Record<string, unknown> };
    return data.result ?? {};
  },
  async updateRecord(zoneId, recordId, record) {
    const [token] = requireCreds(["CLOUDFLARE_API_TOKEN"], "Cloudflare DNS");
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ type: record.type.toUpperCase(), name: record.name, content: record.content, ttl: record.ttl ?? 300, proxied: record.proxied ?? false }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare DNS returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { result?: Record<string, unknown> };
    return data.result ?? {};
  },
  async deleteRecord(zoneId, recordId) {
    const [token] = requireCreds(["CLOUDFLARE_API_TOKEN"], "Cloudflare DNS");
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Cloudflare DNS returned HTTP ${response.status}.`, 502);
  },
};

// ---------------------------------------------------------------------------
// Minimal real ACME v2 client (RFC 8555) with ES256 account key + DNS-01 helper
// ---------------------------------------------------------------------------
function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}
function derInt(value: number): Buffer {
  const bytes: number[] = [];
  let n = value;
  if (n === 0) bytes.push(0);
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  if ((bytes[0] ?? 0) & 0x80) bytes.unshift(0);
  return der(0x02, Buffer.from(bytes));
}

export interface AcmeAccount {
  privateKeyPem: string;
  jwk: { kty: "EC"; crv: "P-256"; x: string; y: string };
  kid: string | null;
}

export function generateAcmeAccount(): AcmeAccount {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwkRaw = publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  if (!jwkRaw.x || !jwkRaw.y) throw new AppError("INTERNAL_ERROR", "Could not derive ACME account JWK.", 500);
  return { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), jwk: { kty: "EC", crv: "P-256", x: jwkRaw.x, y: jwkRaw.y }, kid: null };
}

export function acmeJwkThumbprint(account: AcmeAccount): string {
  const canonical = JSON.stringify({ crv: account.jwk.crv, kty: account.jwk.kty, x: account.jwk.x, y: account.jwk.y });
  return base64url(createHash("sha256").update(canonical).digest());
}

export function dns01TxtValue(token: string, account: AcmeAccount): string {
  const keyAuthorization = `${token}.${acmeJwkThumbprint(account)}`;
  return base64url(createHash("sha256").update(keyAuthorization).digest());
}

function buildCsr(domain: string): { csrDer: Buffer; certKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("hex");
  const oidCN = der(0x06, Buffer.from("550403", "hex"));
  const cnValue = der(0x0c, Buffer.from(domain, "utf8"));
  const atv = der(0x30, Buffer.concat([oidCN, cnValue]));
  const rdn = der(0x31, atv);
  const name = der(0x30, rdn);
  const version = derInt(0);
  // SubjectAltName extension: SEQUENCE of primitive [2] IA5String dNSName
  const dnsName = der(0x82, Buffer.from(domain, "utf8"));
  const san = der(0x30, dnsName);
  const extOid = der(0x06, Buffer.from("551d11", "hex")); // 2.5.29.17 subjectAltName
  const extValue = der(0x04, san);
  const extension = der(0x30, Buffer.concat([extOid, extValue]));
  const extensions = der(0x30, extension);
  const attributes = der(0xa0, extensions);
  const certReqInfo = der(0x30, Buffer.concat([version, name, Buffer.from(spki, "hex"), attributes]));
  const signature = cryptoSign("sha256", certReqInfo, { key: privateKey, dsaEncoding: "ieee-p1363" });
  const algId = der(0x30, Buffer.concat([der(0x06, Buffer.from("2a8648ce3d0201", "hex")), der(0x06, Buffer.from("2a8648ce3d030107", "hex"))]));
  const sigBits = der(0x03, Buffer.concat([Buffer.from([0x00]), signature]));
  const csr = der(0x30, Buffer.concat([certReqInfo, algId, sigBits]));
  return { csrDer: csr, certKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}

export class AcmeClient {
  readonly directoryUrl: string;
  private readonly fetchImpl: typeof fetch;
  private nonce: string | null = null;
  private directory: { newNonce: string; newAccount: string; newOrder: string; revokeCert?: string } | null = null;

  constructor(directoryUrl: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.directoryUrl = directoryUrl;
    this.fetchImpl = fetchImpl;
  }

  private async getDirectory() {
    if (this.directory) return this.directory;
    const response = await this.fetchImpl(this.directoryUrl, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME directory returned HTTP ${response.status}.`, 502);
    const directory = (await response.json()) as { newNonce?: string; newAccount?: string; newOrder?: string; revokeCert?: string };
    if (!directory.newNonce || !directory.newAccount || !directory.newOrder) throw new AppError("PROVIDER_ERROR", "ACME directory is incomplete.", 502);
    this.directory = { newNonce: directory.newNonce, newAccount: directory.newAccount, newOrder: directory.newOrder, ...(directory.revokeCert ? { revokeCert: directory.revokeCert } : {}) };
    return this.directory;
  }

  async getNonce(): Promise<string> {
    if (this.nonce) return this.nonce;
    const dir = await this.getDirectory();
    const response = await this.fetchImpl(dir.newNonce!, { method: "HEAD", signal: AbortSignal.timeout(15_000) });
    const nonce = response.headers.get("replay-nonce");
    if (!nonce) throw new AppError("PROVIDER_ERROR", "ACME server did not return a replay nonce.", 502);
    this.nonce = nonce;
    return nonce;
  }

  private async postJws(url: string, account: AcmeAccount, payload: Record<string, unknown> | null, useJwk = false): Promise<Response> {
    const nonce = await this.getNonce();
    this.nonce = null;
    const protectedHeader: Record<string, unknown> = { alg: "ES256", nonce, url };
    if (useJwk || !account.kid) protectedHeader.jwk = account.jwk;
    else protectedHeader.kid = account.kid;
    const protectedB64 = base64url(JSON.stringify(protectedHeader));
    const payloadB64 = payload === null ? "" : base64url(JSON.stringify(payload));
    const signature = cryptoSign("sha256", Buffer.from(`${protectedB64}.${payloadB64}`), { key: createPrivateKey(account.privateKeyPem), dsaEncoding: "ieee-p1363" });
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/jose+json" },
      body: JSON.stringify({ protected: protectedB64, payload: payloadB64, signature: base64url(signature) }),
      signal: AbortSignal.timeout(30_000),
    });
    const nextNonce = response.headers.get("replay-nonce");
    if (nextNonce) this.nonce = nextNonce;
    return response;
  }

  async registerAccount(account: AcmeAccount, contactEmail: string): Promise<AcmeAccount> {
    const dir = await this.getDirectory();
    const response = await this.postJws(dir.newAccount!, account, { termsOfServiceAgreed: true, contact: [`mailto:${contactEmail}`] }, true);
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME account registration failed with HTTP ${response.status}.`, 502);
    const kid = response.headers.get("location");
    if (!kid) throw new AppError("PROVIDER_ERROR", "ACME account registration returned no account URL.", 502);
    return { ...account, kid };
  }

  async createOrder(account: AcmeAccount, domains: string[]): Promise<{ orderUrl: string; status: string; authorizations: string[]; finalize: string; raw: Record<string, unknown> }> {
    const dir = await this.getDirectory();
    const response = await this.postJws(dir.newOrder!, account, { identifiers: domains.map((domain) => ({ type: "dns", value: domain })) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME order creation failed with HTTP ${response.status}.`, 502);
    const orderUrl = response.headers.get("location");
    if (!orderUrl) throw new AppError("PROVIDER_ERROR", "ACME order response has no location.", 502);
    const raw = (await response.json()) as { status?: string; authorizations?: string[]; finalize?: string };
    return { orderUrl, status: String(raw.status ?? "pending"), authorizations: raw.authorizations ?? [], finalize: String(raw.finalize ?? ""), raw: raw as Record<string, unknown> };
  }

  async getAuthorizationChallenge(account: AcmeAccount, authorizationUrl: string): Promise<{ status: string; token: string; challengeUrl: string; domain: string }> {
    const response = await this.postJws(authorizationUrl, account, null);
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME authorization failed with HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { status?: string; identifier?: { value?: string }; challenges?: Array<{ type?: string; token?: string; url?: string }> };
    const challenge = (data.challenges ?? []).find((c) => c.type === "dns-01");
    if (!challenge?.token || !challenge.url) throw new AppError("PROVIDER_ERROR", "ACME server did not offer a dns-01 challenge.", 502);
    return { status: String(data.status ?? "pending"), token: challenge.token, challengeUrl: challenge.url, domain: String(data.identifier?.value ?? "") };
  }

  async acceptChallenge(account: AcmeAccount, challengeUrl: string): Promise<void> {
    const response = await this.postJws(challengeUrl, account, {});
    if (!response.ok && response.status !== 200) throw new AppError("PROVIDER_ERROR", `ACME challenge acceptance failed with HTTP ${response.status}.`, 502);
  }

  async finalizeOrder(account: AcmeAccount, domain: string, finalizeUrl: string): Promise<{ certificateUrl: string; status: string; certKeyPem: string }> {
    const { csrDer, certKeyPem } = buildCsr(domain);
    const response = await this.postJws(finalizeUrl, account, { csr: base64url(csrDer) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME finalize failed with HTTP ${response.status}.`, 502);
    const data = (await response.json()) as { status?: string; certificate?: string };
    let certificateUrl = data.certificate ?? "";
    if (!certificateUrl) {
      const orderResponse = await this.postJws(finalizeUrl.replace(/\/finalize$/, ""), account, null);
      const order = (await orderResponse.json()) as { certificate?: string; status?: string };
      certificateUrl = order.certificate ?? "";
    }
    if (!certificateUrl) throw new AppError("PROVIDER_ERROR", "ACME certificate is not ready yet. Retry status polling.", 502);
    return { certificateUrl, status: data.status ?? "processing", certKeyPem };
  }

  async downloadCertificate(account: AcmeAccount, certificateUrl: string): Promise<string> {
    const response = await this.postJws(certificateUrl, account, null);
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `ACME certificate download failed with HTTP ${response.status}.`, 502);
    return response.text();
  }
}

export { startDns01Challenge } from "./acme-flow";
