import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import pino from "pino";
import { getRequestContext, withRequestContext } from "../request-context";
import { REDACTED, redact } from "../redact";

describe("request context", () => {
  it("propagates requestId across async boundaries and isolates concurrent requests", async () => {
    const run = (requestId: string) =>
      withRequestContext(
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { requestId, store: getRequestContext()?.requestId, route: getRequestContext()?.route };
        },
        { requestId, route: "/api/test" },
      );
    const [a, b] = await Promise.all([run("req_a"), run("req_b")]);
    expect(a).toEqual({ requestId: "req_a", store: "req_a", route: "/api/test" });
    expect(b).toEqual({ requestId: "req_b", store: "req_b", route: "/api/test" });
    expect(getRequestContext()).toBeUndefined();
  });

  it("attaches requestId, orgId and userId to pino log lines via mixin", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const testLogger = pino(
      {
        base: { service: "test" },
        mixin() {
          const store = getRequestContext();
          return store ? { requestId: store.requestId, ...(store.orgId ? { orgId: store.orgId } : {}), ...(store.userId ? { userId: store.userId } : {}) } : {};
        },
      },
      stream,
    );
    withRequestContext(() => testLogger.info({ action: "demo" }, "hello"), { requestId: "req_123", orgId: "org_1", userId: "user_1" });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.requestId).toBe("req_123");
    expect(parsed.orgId).toBe("org_1");
    expect(parsed.userId).toBe("user_1");
    expect(parsed.msg).toBe("hello");
  });
});

describe("redact", () => {
  it("masks secret keys, emails and truncates long strings without mutating input", () => {
    const input = { email: "a@b.com", nested: { apiKey: "sk_live_123", cookie: "abc", safe: "ok", authorization: "Bearer x" }, list: [{ password: "p" }], long: "x".repeat(800) };
    const out = redact(input) as Record<string, any>;
    expect(out.email).toBe(REDACTED);
    expect(out.nested.apiKey).toBe(REDACTED);
    expect(out.nested.cookie).toBe(REDACTED);
    expect(out.nested.authorization).toBe(REDACTED);
    expect(out.nested.safe).toBe("ok");
    expect(out.list[0].password).toBe(REDACTED);
    expect(String(out.long)).toContain("[truncated]");
    expect(input.nested.apiKey).toBe("sk_live_123");
  });

  it("handles circular references", () => {
    const a: Record<string, unknown> = { name: "root" };
    a.self = a;
    const out = redact(a) as Record<string, unknown>;
    expect(out.self).toBe("[circular]");
  });
});
