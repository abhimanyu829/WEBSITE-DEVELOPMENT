import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GATE2_HANDOFF_TTL_SECONDS,
  GATE2_MAX_SYNC_FILES,
  createGate2S2SHeaders,
  isGate2SensitivePath,
  mintGate2HandoffToken,
  sanitizeGate2ExportFiles,
  validateGate2SyncFiles,
  verifyGate2HandoffToken,
  verifyGate2S2S,
} from "../gate2-handoff";

const SECRET = "gate2-unit-test-secret-0123456789abcdef";
const PREVIOUS = "gate2-previous-secret-fedcba9876543210";
const S2S = "gate2-s2s-unit-test-secret-0123456789";

function expectCode(fn: () => unknown, code: string, status?: number): void {
  try {
    fn();
    throw new Error("expected function to throw");
  } catch (error) {
    expect(error).toMatchObject({ code });
    if (status !== undefined) expect(error).toMatchObject({ status });
  }
}

describe("Gate 2 handoff JWT", () => {
  const now = 1_800_000_000;
  const base = {
    userId: "user-1",
    orgId: "org-1",
    projectId: "project-1",
    threadId: "thread-1",
    jti: "jti-12345678",
    nowSeconds: now,
    secret: SECRET,
  };

  it("mints and verifies pinned claims with the 60s maximum lifetime", () => {
    const token = mintGate2HandoffToken(base);
    expect(token.split(".")).toHaveLength(3);
    const claims = verifyGate2HandoffToken(token, { secret: SECRET, nowSeconds: now + 5 });
    expect(claims).toMatchObject({
      iss: "abhibhi-web",
      aud: "deerflow-gate2",
      sub: "user-1",
      org_id: "org-1",
      project_id: "project-1",
      thread_id: "thread-1",
      jti: "jti-12345678",
      iat: now,
      exp: now + GATE2_HANDOFF_TTL_SECONDS,
    });
  });

  it("rejects expired, over-long and tampered tokens", () => {
    const token = mintGate2HandoffToken(base);
    expectCode(() => verifyGate2HandoffToken(token, { secret: SECRET, nowSeconds: now + GATE2_HANDOFF_TTL_SECONDS }), "AUTH_JWT_EXPIRED", 401);
    expectCode(() => mintGate2HandoffToken({ ...base, ttlSeconds: 61 }), "VALIDATION_ERROR", 400);
    const [header, body, sig] = token.split(".") as [string, string, string];
    const forgedBody = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), project_id: "other-project" })).toString("base64url");
    expectCode(() => verifyGate2HandoffToken(`${header}.${forgedBody}.${sig}`, { secret: SECRET, nowSeconds: now }), "AUTH_JWT_INVALID", 401);
    expectCode(() => verifyGate2HandoffToken(token, { secret: PREVIOUS, nowSeconds: now }), "AUTH_JWT_INVALID", 401);
    expectCode(() => verifyGate2HandoffToken("not.a.jwt", { secret: SECRET, nowSeconds: now }), "AUTH_JWT_INVALID", 401);
  });

  it("rejects tokens with wrong audience or missing identity claims even when signed", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ iss: "abhibhi-web", aud: "someone-else", sub: "u", org_id: "o", project_id: "p", thread_id: "t", jti: "j", iat: now, exp: now + 30 }),
    ).toString("base64url");
    const sig = createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
    expectCode(() => verifyGate2HandoffToken(`${header}.${payload}.${sig}`, { secret: SECRET, nowSeconds: now }), "AUTH_JWT_INVALID", 401);
  });
});

describe("Gate 2 S2S HMAC", () => {
  const now = 1_800_000_000;

  it("signs and verifies timestamp + raw body", () => {
    const body = JSON.stringify({ userId: "u1" });
    const headers = createGate2S2SHeaders(body, { timestamp: String(now), secret: S2S });
    expect(() =>
      verifyGate2S2S({
        protocolVersion: headers["x-abhibhi-protocol-version"],
        timestamp: headers["x-abhibhi-timestamp"],
        signature: headers["x-abhibhi-signature"],
        rawBody: body,
        nowSeconds: now + 10,
        secret: S2S,
      }),
    ).not.toThrow();
  });

  it("rejects unknown protocol with 426 and clock skew / bad signature", () => {
    const body = "{}";
    const headers = createGate2S2SHeaders(body, { timestamp: String(now), secret: S2S });
    expectCode(
      () => verifyGate2S2S({ protocolVersion: "2", timestamp: headers["x-abhibhi-timestamp"], signature: headers["x-abhibhi-signature"], rawBody: body, nowSeconds: now, secret: S2S }),
      "PROTOCOL_VERSION_UNSUPPORTED",
      426,
    );
    expectCode(
      () => verifyGate2S2S({ protocolVersion: "1", timestamp: String(now - 301), signature: headers["x-abhibhi-signature"], rawBody: body, nowSeconds: now, secret: S2S }),
      "AUTH_HMAC_CLOCK_SKEW",
      401,
    );
    expectCode(
      () => verifyGate2S2S({ protocolVersion: "1", timestamp: headers["x-abhibhi-timestamp"], signature: "0".repeat(64), rawBody: body, nowSeconds: now, secret: S2S }),
      "AUTH_HMAC_INVALID",
      401,
    );
    expectCode(
      () => verifyGate2S2S({ protocolVersion: "1", timestamp: headers["x-abhibhi-timestamp"], signature: headers["x-abhibhi-signature"], rawBody: body + " ", nowSeconds: now, secret: S2S }),
      "AUTH_HMAC_INVALID",
      401,
    );
  });

  it("accepts the previous secret during rotation", () => {
    const body = JSON.stringify({ reason: "admin.models.update" });
    const headers = createGate2S2SHeaders(body, { timestamp: String(now), secret: PREVIOUS });
    expect(() =>
      verifyGate2S2S({
        protocolVersion: "1",
        timestamp: headers["x-abhibhi-timestamp"],
        signature: headers["x-abhibhi-signature"],
        rawBody: body,
        nowSeconds: now,
        secret: S2S,
        previousSecret: PREVIOUS,
      }),
    ).not.toThrow();
  });
});

describe("Gate 2 workspace path policy", () => {
  it("blocks traversal, hidden credential and key material paths", () => {
    for (const path of [
      ".env",
      ".env.local",
      ".git/config",
      "nested/.ssh/id_rsa",
      "deploy/server.pem",
      "cert.key",
      "credentials.json",
      "secrets/prod.json",
      "kubeconfig",
      "service-account-prod.json",
      "../outside.ts",
      "a/../../b.ts",
      "C:/Windows/system32",
      "private_key.txt",
    ]) {
      expect(isGate2SensitivePath(path), path).toBe(true);
    }
    for (const path of ["src/index.ts", "README.md", "package.json", "public/logo.svg", "app/api/route.ts"]) {
      expect(isGate2SensitivePath(path), path).toBe(false);
    }
  });

  it("filters export files (sensitive, duplicate, oversized) and preserves versions", () => {
    const files = sanitizeGate2ExportFiles([
      { path: "src/index.ts", content: "export {};", version: 3 },
      { path: "src/index.ts", content: "duplicate", version: 4 },
      { path: ".env", content: "SECRET=1", version: 1 },
      { path: "src/big.ts", content: "x".repeat(1_500_001), version: 2 },
      { path: "README.md", content: "hi" },
    ]);
    expect(files).toEqual([
      { path: "src/index.ts", content: "export {};", version: 3 },
      { path: "README.md", content: "hi", version: 1 },
    ]);
  });

  it("validates sync files: rejects sensitive paths, duplicates, oversize and too many files", () => {
    expect(validateGate2SyncFiles([{ path: "src/a.ts", content: "1" }])).toEqual([{ path: "src/a.ts", content: "1" }]);
    expectCode(() => validateGate2SyncFiles([{ path: ".env", content: "x" }]), "VALIDATION_ERROR", 400);
    expectCode(
      () =>
        validateGate2SyncFiles([
          { path: "a.ts", content: "1" },
          { path: "a.ts", content: "2" },
        ]),
      "VALIDATION_ERROR",
      400,
    );
    expectCode(() => validateGate2SyncFiles([{ path: "a.ts", content: "x".repeat(1_500_001) }]), "VALIDATION_ERROR", 413);
    const many = Array.from({ length: GATE2_MAX_SYNC_FILES + 1 }, (_, i) => ({ path: `f${i}.ts`, content: "x" }));
    expectCode(() => validateGate2SyncFiles(many), "VALIDATION_ERROR", 400);
  });
});
