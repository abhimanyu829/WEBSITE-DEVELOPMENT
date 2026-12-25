import { X509Certificate } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError, type AuthContext, type JsonObject } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";
import {
  AcmeClient,
  REGISTRARS,
  checkDnsPropagation,
  computeDomainStatus,
  dns01TxtValue,
  generateAcmeAccount,
  generateVerificationToken,
  normalizeDomain,
  resolveDnsRecords,
  validateDomainName,
  verifyTxtToken,
  type AcmeAccount,
  type DomainStatus,
} from "@getlayers/domains";
import { ConnectorVault } from "@getlayers/connectors";
import { ensureExtensionSeed } from "@/features/bootstrap";
import { checkFeature } from "@/features/entitlements/engine";
import { recordActivity } from "@/features/activity/activity";

function cnameTarget(): string {
  return readEnv("CUSTOM_DOMAIN_CNAME_TARGET") ?? "sites.abhihideveloper.local";
}

function nowIso(): string {
  return new Date().toISOString();
}

export interface ManagedDomainView {
  id: string;
  customDomainId: string | null;
  domainId: string | null;
  projectId: string | null;
  domain: string;
  status: DomainStatus;
  productionReady: boolean;
  reasons: string[];
  verificationStatus: "pending" | "verified" | "failed" | null;
  dnsStatus: "pending" | "propagated" | "incorrect" | null;
  sslStatus: "pending" | "active" | "failed" | "expired" | null;
  sslExpiresAt: string | null;
  assignmentStatus: string | null;
  verification: Record<string, unknown> | null;
  instructions: { txtName: string; txtValue: string; cnameHost: string; cnameTarget: string };
  createdAt: string | null;
}

async function findRegisteredDomain(orgId: string, customDomainId: string): Promise<Record<string, unknown> | null> {
  const store = getStore();
  const rows = await store.list<Record<string, unknown>>("registered_domains", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 });
  return rows.find((row) => {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    return meta.custom_domain_id === customDomainId;
  }) ?? null;
}

function metaOf(row: Record<string, unknown> | null): Record<string, unknown> {
  return row && row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
}

export async function listManagedDomains(orgId: string): Promise<ManagedDomainView[]> {
  await ensureExtensionSeed();
  const store = getStore();
  const domains = await store.listCustomDomains(orgId);
  const [registrations, verifications, assignments, certificates] = await Promise.all([
    store.list<Record<string, unknown>>("registered_domains", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("domain_verification_records", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("domain_assignments", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
    store.list<Record<string, unknown>>("domain_ssl_certificates", { org_id: orgId }, { orderBy: "created_at", ascending: false, limit: 200 }),
  ]);
  return domains.map((custom) => {
    const registered = registrations.find((row) => metaOf(row).custom_domain_id === custom.id) ?? null;
    const verification = verifications.find((row) => row.domain_id === registered?.id) ?? null;
    const assignment = assignments.find((row) => row.custom_domain_id === custom.id) ?? null;
    const certificate = certificates.find((row) => row.domain_id === registered?.id) ?? null;
    const meta = metaOf(registered);
    const dnsStatus = (meta.dns_status as "pending" | "propagated" | "incorrect" | undefined) ?? "pending";
    const verificationStatus = custom.verification_status === "verified" ? "verified" : custom.verification_status === "failed" ? "failed" : (verification?.status as "pending" | "failed" | undefined) ?? "pending";
    let sslStatus: "pending" | "active" | "failed" | "expired" = certificate?.status === "active" ? "active" : certificate?.status === "failed" ? "failed" : certificate?.status === "expired" ? "expired" : "pending";
    const sslExpiresAt = typeof certificate?.expires_at === "string" ? certificate.expires_at : null;
    if (sslStatus === "active" && sslExpiresAt && Date.parse(sslExpiresAt) <= Date.now()) sslStatus = "expired";
    const computed = computeDomainStatus({
      verificationStatus,
      dnsStatus,
      sslStatus,
      sslExpiresAt,
      assignmentStatus: (assignment?.status as "pending_verification" | "verification_required" | "dns_incorrect" | "active" | "suspended" | "removed" | null) ?? "pending_verification",
    });
    return {
      id: custom.id,
      customDomainId: custom.id,
      domainId: registered ? String(registered.id) : null,
      projectId: custom.project_id,
      domain: custom.domain,
      status: computed.status,
      productionReady: computed.productionReady,
      reasons: computed.reasons,
      verificationStatus,
      dnsStatus,
      sslStatus,
      sslExpiresAt,
      assignmentStatus: assignment ? String(assignment.status) : null,
      verification: verification ? { id: verification.id, token: verification.token, method: verification.method, status: verification.status, detail: verification.detail ?? null } : null,
      instructions: useDomainInstructions(custom.domain, verification ? String(verification.token) : ""),
      createdAt: custom.created_at,
    };
  });
}

function useDomainInstructions(domain: string, token: string): { txtName: string; txtValue: string; cnameHost: string; cnameTarget: string } {
  return {
    txtName: `_abhihideveloper.${domain}`,
    txtValue: token,
    cnameHost: domain.startsWith("www.") ? domain : `www.${domain}`,
    cnameTarget: cnameTarget(),
  };
}

export async function connectManagedDomain(input: { auth: AuthContext; projectId: string; domain: string }): Promise<ManagedDomainView> {
  await ensureExtensionSeed();
  const validation = validateDomainName(input.domain);
  if (!validation.valid) throw new AppError("VALIDATION_ERROR", validation.reason ?? "Invalid domain name.", 400);
  const domain = validation.domain;
  await checkFeature({ orgId: input.auth.orgId, featureKey: "custom_domains", userId: input.auth.userId });
  const store = getStore();
  const custom = await store.addCustomDomain({
    orgId: input.auth.orgId,
    projectId: input.projectId,
    domain,
    cnameTarget: cnameTarget(),
    userId: input.auth.userId,
  });
  const token = generateVerificationToken();
  const registered = await store.insertRow("registered_domains", {
    org_id: input.auth.orgId,
    domain,
    registrar_key: null,
    dns_provider_key: readEnv("CLOUDFLARE_API_TOKEN") ? "cloudflare-dns" : "generic",
    status: "pending_verification",
    expires_at: null,
    auto_renew: false,
    metadata: { custom_domain_id: custom.id, project_id: input.projectId, dns_status: "pending", source: "byod" },
  });
  await store.insertRow("domain_verification_records", {
    org_id: input.auth.orgId,
    domain_id: registered.id,
    method: "txt",
    token,
    status: "pending",
    verified_at: null,
    detail: "Add the TXT record and run verification.",
  });
  await store.insertRow("domain_assignments", {
    org_id: input.auth.orgId,
    domain_id: registered.id,
    custom_domain_id: custom.id,
    project_id: input.projectId,
    deployment_id: null,
    status: "pending_verification",
    is_canonical: true,
    redirect_to: null,
  });
  await store.insertRow("domain_ssl_certificates", {
    org_id: input.auth.orgId,
    domain_id: registered.id,
    issuer: null,
    status: "pending",
    sans: [domain],
    issued_at: null,
    expires_at: null,
    key_ref: null,
    metadata: {},
  });
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: "domain.connected",
    resource_type: "custom_domain",
    resource_id: custom.id,
    metadata: { domain, projectId: input.projectId },
  });
  await recordActivity({ orgId: input.auth.orgId, userId: input.auth.userId, eventType: "domain_connected", entityType: "custom_domain", entityId: custom.id, projectId: input.projectId, metadata: { domain } });
  const list = await listManagedDomains(input.auth.orgId);
  const created = list.find((item) => item.customDomainId === custom.id);
  if (!created) throw new AppError("INTERNAL_ERROR", "Domain was created but could not be loaded.", 500);
  return created;
}

export async function verifyManagedDomain(input: { auth: AuthContext; customDomainId: string }): Promise<ManagedDomainView> {
  await ensureExtensionSeed();
  const store = getStore();
  const custom = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.customDomainId, org_id: input.auth.orgId });
  if (!custom) throw new AppError("NOT_FOUND", "Domain not found.", 404);
  const registered = await findRegisteredDomain(input.auth.orgId, input.customDomainId);
  if (!registered) throw new AppError("NOT_FOUND", "Domain verification record not found.", 404);
  const verification = await store.getOne<Record<string, unknown>>("domain_verification_records", { domain_id: registered.id, org_id: input.auth.orgId });
  if (!verification) throw new AppError("NOT_FOUND", "Verification challenge not found.", 404);
  const domain = normalizeDomain(String(custom.domain));
  const recordName = `_abhihideveloper.${domain}`;
  let verified = false;
  let detail = "";
  try {
    const records = await resolveDnsRecords(recordName, "TXT");
    verified = verifyTxtToken(records, String(verification.token));
    detail = verified ? "Ownership TXT record verified." : records.length === 0 ? `No TXT records found at ${recordName}.` : "TXT record does not match the verification token.";
  } catch (error) {
    detail = error instanceof Error ? `DNS lookup failed: ${error.message}` : "DNS lookup failed.";
    verified = false;
  }
  await store.updateRows("domain_verification_records", { id: verification.id }, { status: verified ? "verified" : "failed", verified_at: verified ? nowIso() : null, detail });
  await store.updateRows("custom_domains", { id: input.customDomainId }, { verification_status: verified ? "verified" : "failed" });
  await store.writeAudit({
    org_id: input.auth.orgId,
    actor_user_id: input.auth.userId,
    action: verified ? "domain.verified" : "domain.verification_failed",
    resource_type: "custom_domain",
    resource_id: input.customDomainId,
    metadata: { domain, detail },
  });
  if (verified) await recordActivity({ orgId: input.auth.orgId, userId: input.auth.userId, eventType: "domain_verified", entityType: "custom_domain", entityId: input.customDomainId, metadata: { domain } });
  const list = await listManagedDomains(input.auth.orgId);
  return list.find((item) => item.customDomainId === input.customDomainId) ?? list[0]!;
}

export async function checkManagedDomainDns(input: { auth: AuthContext; customDomainId: string }): Promise<ManagedDomainView> {
  await ensureExtensionSeed();
  const store = getStore();
  const custom = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.customDomainId, org_id: input.auth.orgId });
  if (!custom) throw new AppError("NOT_FOUND", "Domain not found.", 404);
  const registered = await findRegisteredDomain(input.auth.orgId, input.customDomainId);
  if (!registered) throw new AppError("NOT_FOUND", "Domain registration not found.", 404);
  const domain = normalizeDomain(String(custom.domain));
  const expected = cnameTarget();
  let matched = false;
  let detail = "";
  let matchedRecord: string | null = null;
  try {
    const cnames = await resolveDnsRecords(domain, "CNAME");
    const targetNorm = expected.replace(/\.$/, "").toLowerCase();
    matchedRecord = cnames.find((record) => record.replace(/\.$/, "").toLowerCase() === targetNorm) ?? null;
    matched = matchedRecord !== null;
    if (!matched) {
      const resolves = await checkDnsPropagation({ domain, type: "A", expected }).catch(() => false);
      matched = resolves;
      if (!resolves) {
        const addresses = await resolveDnsRecords(domain, "A").catch(() => []);
        detail = addresses.length > 0 ? `Domain resolves to ${addresses.join(", ")}, not ${expected}.` : `No CNAME or A record found for ${domain}. Point it to ${expected}.`;
      }
    }
  } catch (error) {
    detail = error instanceof Error ? `DNS lookup failed: ${error.message}` : "DNS lookup failed.";
    matched = false;
  }
  const dnsStatus = matched ? "propagated" : "incorrect";
  const meta = { ...metaOf(registered), dns_status: dnsStatus, dns_checked_at: nowIso(), dns_detail: detail || null };
  await store.updateRows("registered_domains", { id: registered.id }, { metadata: meta, status: matched ? String(registered.status === "pending_verification" ? "pending_ssl" : registered.status) : "dns_incorrect" });
  const existingRecord = await store.getOne<Record<string, unknown>>("domain_dns_records", { domain_id: registered.id, org_id: input.auth.orgId, type: "CNAME" });
  const recordPayload = {
    org_id: input.auth.orgId,
    domain_id: registered.id,
    zone_id: null,
    type: "CNAME",
    name: domain,
    content: expected,
    ttl: 300,
    proxied: false,
    status: matched ? "verified" : "failed",
    metadata: { matchedRecord, detail: detail || null, checkedAt: nowIso() },
    updated_at: nowIso(),
  };
  if (existingRecord) await store.updateRows("domain_dns_records", { id: existingRecord.id }, recordPayload);
  else await store.insertRow("domain_dns_records", recordPayload);
  const assignment = await store.getOne<Record<string, unknown>>("domain_assignments", { custom_domain_id: input.customDomainId, org_id: input.auth.orgId });
  if (assignment && assignment.status !== "suspended" && assignment.status !== "removed") {
    await store.updateRows("domain_assignments", { id: assignment.id }, { status: matched ? "pending_verification" : "dns_incorrect" });
  }
  await store.insertRow("domain_dns_change_events", {
    org_id: input.auth.orgId,
    zone_id: null,
    record_id: existingRecord?.id ?? null,
    action: "dns_check",
    before: { domain, expected },
    after: { matched, detail: detail || null },
    actor_user_id: input.auth.userId,
  });
  const list = await listManagedDomains(input.auth.orgId);
  return list.find((item) => item.customDomainId === input.customDomainId) ?? list[0]!;
}

export async function createAcmeOrder(input: { auth: AuthContext; customDomainId: string }): Promise<{ certificateId: string; txtName: string; txtValue: string; orderUrl: string }> {
  await ensureExtensionSeed();
  const directoryUrl = readEnv("ACME_DIRECTORY_URL");
  const contactEmail = readEnv("ACME_CONTACT_EMAIL");
  if (!directoryUrl || !contactEmail) throw new AppError("PROVIDER_NOT_CONFIGURED", "Managed SSL requires ACME_DIRECTORY_URL and ACME_CONTACT_EMAIL.", 503);
  const vault = new ConnectorVault();
  const store = getStore();
  const custom = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.customDomainId, org_id: input.auth.orgId });
  if (!custom) throw new AppError("NOT_FOUND", "Domain not found.", 404);
  const registered = await findRegisteredDomain(input.auth.orgId, input.customDomainId);
  if (!registered) throw new AppError("NOT_FOUND", "Domain registration not found.", 404);
  const domain = normalizeDomain(String(custom.domain));
  const client = new AcmeClient(directoryUrl);
  let account = generateAcmeAccount();
  account = await client.registerAccount(account, contactEmail);
  const order = await client.createOrder(account, [domain]);
  const authz = order.authorizations[0];
  if (!authz) throw new AppError("PROVIDER_ERROR", "ACME order returned no authorization.", 502);
  const challenge = await client.getAuthorizationChallenge(account, authz);
  const txtValue = dns01TxtValue(challenge.token, account);
  const encryptedAccount = vault.encrypt(JSON.stringify(account));
  const certificate = await store.getOne<Record<string, unknown>>("domain_ssl_certificates", { domain_id: registered.id, org_id: input.auth.orgId });
  const metadata: JsonObject = {
    acme: {
      directoryUrl,
      encryptedAccount,
      orderUrl: order.orderUrl,
      finalizeUrl: order.finalize,
      challengeUrl: challenge.challengeUrl,
      token: challenge.token,
      txtName: `_acme-challenge.${domain}`,
      txtValue,
    },
    stage: "awaiting_dns",
  };
  const payload = {
    issuer: "ACME",
    status: "pending",
    sans: [domain],
    metadata,
  };
  if (certificate) await store.updateRows("domain_ssl_certificates", { id: certificate.id }, payload);
  else await store.insertRow("domain_ssl_certificates", { org_id: input.auth.orgId, domain_id: registered.id, issued_at: null, expires_at: null, key_ref: null, ...payload });
  await store.insertRow("domain_dns_records", {
    org_id: input.auth.orgId,
    domain_id: registered.id,
    zone_id: null,
    type: "TXT",
    name: `_acme-challenge.${domain}`,
    content: txtValue,
    ttl: 120,
    proxied: false,
    status: "pending",
    metadata: { purpose: "acme_dns01" },
    updated_at: nowIso(),
  });
  await store.insertRow("domain_ssl_events", { org_id: input.auth.orgId, domain_id: registered.id, certificate_id: certificate?.id ?? null, event_type: "acme_order_created", detail: `DNS-01 challenge created for ${domain}` });
  await store.writeAudit({ org_id: input.auth.orgId, actor_user_id: input.auth.userId, action: "domain.ssl_order_created", resource_type: "domain_ssl_certificate", resource_id: String(certificate?.id ?? registered.id), metadata: { domain } });
  const latest = await store.getOne<Record<string, unknown>>("domain_ssl_certificates", { domain_id: registered.id, org_id: input.auth.orgId });
  return { certificateId: String(latest?.id ?? ""), txtName: `_acme-challenge.${domain}`, txtValue, orderUrl: order.orderUrl };
}

export async function completeAcmeOrder(input: { auth: AuthContext; customDomainId: string }): Promise<ManagedDomainView> {
  await ensureExtensionSeed();
  const store = getStore();
  const custom = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.customDomainId, org_id: input.auth.orgId });
  if (!custom) throw new AppError("NOT_FOUND", "Domain not found.", 404);
  const registered = await findRegisteredDomain(input.auth.orgId, input.customDomainId);
  if (!registered) throw new AppError("NOT_FOUND", "Domain registration not found.", 404);
  const domain = normalizeDomain(String(custom.domain));
  const certificate = await store.getOne<Record<string, unknown>>("domain_ssl_certificates", { domain_id: registered.id, org_id: input.auth.orgId });
  if (!certificate) throw new AppError("NOT_FOUND", "Start the certificate order first.", 404);
  const metadata = metaOf(certificate);
  const acme = (metadata.acme ?? null) as {
    directoryUrl?: string;
    encryptedAccount?: { keyId: string; ciphertext: string; iv: string; authTag: string; algorithm: "aes-256-gcm" };
    orderUrl?: string;
    finalizeUrl?: string;
    challengeUrl?: string;
    token?: string;
    txtName?: string;
    txtValue?: string;
  } | null;
  if (!acme?.encryptedAccount || !acme.challengeUrl || !acme.finalizeUrl || !acme.directoryUrl || !acme.txtName || !acme.txtValue) {
    throw new AppError("CONFLICT", "Certificate order is missing ACME state. Start a new order.", 409);
  }
  const vault = new ConnectorVault();
  const account = JSON.parse(vault.decrypt(acme.encryptedAccount)) as AcmeAccount;
  const records = await resolveDnsRecords(acme.txtName, "TXT");
  const matches = records.some((record) => record.replace(/^"|"$/g, "").trim() === acme.txtValue);
  if (!matches) {
    await store.updateRows("domain_ssl_certificates", { id: certificate.id }, { metadata: { ...metadata, stage: "awaiting_dns", lastCheckedAt: nowIso(), lastDetail: `TXT record not found at ${acme.txtName}` } });
    await store.insertRow("domain_ssl_events", { org_id: input.auth.orgId, domain_id: registered.id, certificate_id: certificate.id, event_type: "dns_check_failed", detail: `TXT record not found at ${acme.txtName}` });
    throw new AppError("VALIDATION_ERROR", `DNS-01 TXT record is not visible yet at ${acme.txtName}. Wait for propagation and retry.`, 409);
  }
  const client = new AcmeClient(acme.directoryUrl);
  await client.acceptChallenge(account, acme.challengeUrl);
  const finalized = await client.finalizeOrder(account, domain, acme.finalizeUrl);
  const certPem = await client.downloadCertificate(account, finalized.certificateUrl);
  const parsed = new X509Certificate(certPem);
  const expiresAt = new Date(parsed.validTo).toISOString();
  const encryptedKey = vault.encrypt(finalized.certKeyPem);
  await store.updateRows("domain_ssl_certificates", { id: certificate.id }, {
    issuer: parsed.issuer,
    status: "active",
    sans: [domain],
    issued_at: nowIso(),
    expires_at: expiresAt,
    key_ref: encryptedKey.keyId,
    metadata: { stage: "issued", certificatePem: certPem, encryptedKey, serialNumber: parsed.serialNumber },
  });
  await store.insertRow("domain_ssl_events", { org_id: input.auth.orgId, domain_id: registered.id, certificate_id: certificate.id, event_type: "certificate_issued", detail: `Certificate issued for ${domain}, expires ${expiresAt}` });
  const assignment = await store.getOne<Record<string, unknown>>("domain_assignments", { custom_domain_id: input.customDomainId, org_id: input.auth.orgId });
  const verification = await store.getOne<Record<string, unknown>>("domain_verification_records", { domain_id: registered.id, org_id: input.auth.orgId });
  const dnsStatus = String(metaOf(registered).dns_status ?? "pending");
  if (assignment && verification?.status === "verified" && dnsStatus === "propagated" && assignment.status !== "suspended" && assignment.status !== "removed") {
    await store.updateRows("domain_assignments", { id: assignment.id }, { status: "active" });
  }
  await store.writeAudit({ org_id: input.auth.orgId, actor_user_id: input.auth.userId, action: "domain.ssl_issued", resource_type: "domain_ssl_certificate", resource_id: String(certificate.id), metadata: { domain, expiresAt } });
  const list = await listManagedDomains(input.auth.orgId);
  return list.find((item) => item.customDomainId === input.customDomainId) ?? list[0]!;
}

export async function checkDomainAvailability(input: { domain: string; registrarKey?: string | null }): Promise<Record<string, unknown>> {
  const validation = validateDomainName(input.domain);
  if (!validation.valid) throw new AppError("VALIDATION_ERROR", validation.reason ?? "Invalid domain name.", 400);
  const key = input.registrarKey ?? readEnv("DEFAULT_REGISTRAR") ?? "cloudflare-registrar";
  const registrar = REGISTRARS[key];
  if (!registrar) throw new AppError("VALIDATION_ERROR", "Unknown registrar.", 400);
  if (!registrar.isConfigured()) throw new AppError("PROVIDER_NOT_CONFIGURED", `${registrar.name} is not configured. Add its API credentials to check availability.`, 503);
  const result = await registrar.checkAvailability(validation.domain);
  return { ...result, registrar: registrar.key };
}

export async function registerManagedDomain(input: { auth: AuthContext; domain: string; registrarKey?: string | null; years?: number; contact?: Record<string, string> }): Promise<Record<string, unknown>> {
  await ensureExtensionSeed();
  const validation = validateDomainName(input.domain);
  if (!validation.valid) throw new AppError("VALIDATION_ERROR", validation.reason ?? "Invalid domain name.", 400);
  await checkFeature({ orgId: input.auth.orgId, featureKey: "domain_purchase", userId: input.auth.userId });
  const key = input.registrarKey ?? readEnv("DEFAULT_REGISTRAR") ?? "cloudflare-registrar";
  const registrar = REGISTRARS[key];
  if (!registrar) throw new AppError("VALIDATION_ERROR", "Unknown registrar.", 400);
  if (!registrar.isConfigured()) throw new AppError("PROVIDER_NOT_CONFIGURED", `${registrar.name} is not configured. Add its API credentials before purchasing domains.`, 503);
  const years = Math.max(1, Math.min(Math.trunc(input.years ?? 1), 10));
  const store = getStore();
  const existing = await store.getOne<Record<string, unknown>>("registered_domains", { domain: validation.domain });
  if (existing) throw new AppError("CONFLICT", "This domain is already registered in ABHIBHIDEVELOPER.", 409);
  const registration = await store.insertRow("domain_registrations", {
    org_id: input.auth.orgId,
    domain_id: null,
    action: "register",
    amount: 0,
    currency: "INR",
    status: "processing",
    provider_ref: null,
    receipt: null,
    metadata: { registrar: key, years, requestedBy: input.auth.userId },
  });
  try {
    const result = await registrar.register({ domain: validation.domain, years, ...(input.contact ? { contact: input.contact } : {}) });
    const domainRow = await store.insertRow("registered_domains", {
      org_id: input.auth.orgId,
      domain: validation.domain,
      registrar_key: key,
      dns_provider_key: key === "cloudflare-registrar" ? "cloudflare-dns" : "generic",
      status: result.status,
      expires_at: result.expiresAt,
      auto_renew: false,
      metadata: { provider_ref: result.providerRef, years },
    });
    await store.updateRows("domain_registrations", { id: registration.id }, { status: "completed", provider_ref: result.providerRef, domain_id: domainRow.id, receipt: { providerRef: result.providerRef, expiresAt: result.expiresAt } });
    await store.insertRow("domain_renewal_events", { org_id: input.auth.orgId, domain_id: domainRow.id, event_type: "registered", amount: null, currency: "INR", due_at: result.expiresAt });
    await store.writeAudit({ org_id: input.auth.orgId, actor_user_id: input.auth.userId, action: "domain.registered", resource_type: "registered_domain", resource_id: String(domainRow.id), metadata: { domain: validation.domain, registrar: key, providerRef: result.providerRef } });
    return domainRow;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Registrar registration failed.";
    await store.updateRows("domain_registrations", { id: registration.id }, { status: "failed", metadata: { registrar: key, years, error: message } });
    throw error;
  }
}

export async function removeManagedDomain(input: { auth: AuthContext; customDomainId: string }): Promise<void> {
  await ensureExtensionSeed();
  const store = getStore();
  const custom = await store.getOne<Record<string, unknown>>("custom_domains", { id: input.customDomainId, org_id: input.auth.orgId });
  if (!custom) throw new AppError("NOT_FOUND", "Domain not found.", 404);
  const registered = await findRegisteredDomain(input.auth.orgId, input.customDomainId);
  const assignment = await store.getOne<Record<string, unknown>>("domain_assignments", { custom_domain_id: input.customDomainId, org_id: input.auth.orgId });
  if (assignment) await store.updateRows("domain_assignments", { id: assignment.id }, { status: "removed" });
  if (registered) await store.updateRows("registered_domains", { id: registered.id }, { status: "removed" });
  await store.deleteCustomDomain(input.customDomainId, input.auth.orgId, input.auth.userId);
  await store.writeAudit({ org_id: input.auth.orgId, actor_user_id: input.auth.userId, action: "domain.removed", resource_type: "custom_domain", resource_id: input.customDomainId, metadata: { domain: String(custom.domain) } });
}
