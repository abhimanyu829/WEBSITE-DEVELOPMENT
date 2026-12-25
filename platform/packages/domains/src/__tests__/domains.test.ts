import { describe, expect, it } from "vitest";
import { computeDomainStatus, dns01TxtValue, generateAcmeAccount, generateVerificationToken, normalizeDomain, validateDomainName, verifyTxtToken } from "../index";

describe("domain status is computed only from real state", () => {
  it("never reports active without verified ownership, propagated DNS, active cert and active assignment", () => {
    expect(computeDomainStatus({ verificationStatus: "pending", dnsStatus: "pending", sslStatus: null, assignmentStatus: "pending_verification" }).status).toBe("pending_verification");
    expect(computeDomainStatus({ verificationStatus: "verified", dnsStatus: "pending", sslStatus: null, assignmentStatus: "pending_verification" }).status).toBe("dns_propagated");
    expect(computeDomainStatus({ verificationStatus: "verified", dnsStatus: "incorrect", sslStatus: null, assignmentStatus: "pending_verification" }).status).toBe("dns_incorrect");
    expect(computeDomainStatus({ verificationStatus: "verified", dnsStatus: "propagated", sslStatus: "pending", assignmentStatus: "pending_verification" }).status).toBe("certificate_pending");
    const active = computeDomainStatus({ verificationStatus: "verified", dnsStatus: "propagated", sslStatus: "active", sslExpiresAt: new Date(Date.now() + 90 * 86400000).toISOString(), assignmentStatus: "active" });
    expect(active).toMatchObject({ status: "active", productionReady: true });
    const expired = computeDomainStatus({ verificationStatus: "verified", dnsStatus: "propagated", sslStatus: "active", sslExpiresAt: new Date(Date.now() - 1000).toISOString(), assignmentStatus: "active" });
    expect(expired).toMatchObject({ status: "failed", productionReady: false });
    const expiring = computeDomainStatus({ verificationStatus: "verified", dnsStatus: "propagated", sslStatus: "active", sslExpiresAt: new Date(Date.now() + 5 * 86400000).toISOString(), assignmentStatus: "active" });
    expect(expiring.status).toBe("expiring");
    expect(computeDomainStatus({ verificationStatus: "verified", dnsStatus: "propagated", sslStatus: "active", assignmentStatus: "suspended" }).status).toBe("suspended");
  });

  it("validates and normalizes domains and verifies TXT tokens", () => {
    expect(normalizeDomain(" HTTPS://Example.COM/path ")).toBe("example.com");
    expect(validateDomainName("example.com").valid).toBe(true);
    expect(validateDomainName("not a domain").valid).toBe(false);
    expect(validateDomainName("../evil.com").valid).toBe(false);
    const token = generateVerificationToken();
    expect(token.startsWith("getlayers-verify=")).toBe(true);
    expect(verifyTxtToken([`"${token}"`], token)).toBe(true);
    expect(verifyTxtToken(["other"], token)).toBe(false);
  });

  it("generates a real EC ACME account and deterministic DNS-01 digest", () => {
    const account = generateAcmeAccount();
    expect(account.jwk.kty).toBe("EC");
    expect(account.jwk.crv).toBe("P-256");
    const value = dns01TxtValue("token_abc", account);
    expect(value.length).toBeGreaterThan(20);
    expect(value).toBe(dns01TxtValue("token_abc", account));
    expect(value).not.toBe(dns01TxtValue("token_xyz", account));
  });
});
