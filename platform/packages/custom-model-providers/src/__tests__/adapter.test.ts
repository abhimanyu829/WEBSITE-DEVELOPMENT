import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  OpenAICompatibleAdapter,
  ProviderError,
  envPresence,
  isConfigured,
  validateProviderBaseUrl,
  redactSecret,
  type CustomProviderConfig,
  type FetchLike,
} from "../index";
import * as envChecker from "../env/env-checker";

const BASE_CONFIG: CustomProviderConfig = {
  provider_key: "groq",
  display_name: "Groq",
  provider_type: "openai_compatible",
  base_url: "https://api.groq.com/openai/v1",
  api_key_env_var: "GROQ_API_KEY",
  timeout_ms: 1000,
  max_retries: 0,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function adapter(fetchImpl: FetchLike, config: Partial<CustomProviderConfig> = {}, apiKey: string | null = "gsk_test_secret_value") {
  return new OpenAICompatibleAdapter(
    { ...BASE_CONFIG, ...config },
    {
      fetchImpl,
      envLookup: (name) => (name === "GROQ_API_KEY" && apiKey !== null ? apiKey : undefined),
      sleep: async () => undefined,
    },
  );
}

describe("custom provider adapter HTTP contract", () => {
  it("tests connection with GET /models and 200", async () => {
    const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
    const a = adapter(async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization") });
      return jsonResponse({ data: [{ id: "llama-3.3-70b-versatile" }] });
    });
    const result = await a.testConnection();
    expect(result.ok).toBe(true);
    expect(result.httpStatus).toBe(200);
    expect(calls[0]?.url).toBe("https://api.groq.com/openai/v1/models");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.authorization).toBe("Bearer gsk_test_secret_value");
  });

  it("returns a structured 401 failure and redacts the secret from provider error bodies", async () => {
    const a = adapter(async () => jsonResponse({ error: "invalid key gsk_test_secret_value" }, 401));
    const result = await a.testConnection();
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("PROVIDER_UNAUTHORIZED");
    expect(result.httpStatus).toBe(401);
    expect(result.error).not.toContain("gsk_test_secret_value");
    expect(result.error).toContain("[REDACTED]");
  });

  it("times out when the provider hangs past the hard timeout", async () => {
    const a = adapter(async () => {
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    });
    const result = await a.testConnection();
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("PROVIDER_TIMEOUT");
    expect(result.error).toContain("1000ms");
  });

  it("retries transient 5xx responses up to max_retries", async () => {
    let attempts = 0;
    const a = adapter(async () => {
      attempts += 1;
      if (attempts < 3) return jsonResponse({ error: "upstream" }, 503);
      return jsonResponse({ data: [] });
    }, { max_retries: 2 });
    const result = await a.testConnection();
    expect(result.ok).toBe(true);
    expect(attempts).toBe(3);
  });

  it("reports missing API key env var without calling fetch", async () => {
    let called = false;
    const a = adapter(async () => {
      called = true;
      return jsonResponse({});
    }, {}, null);
    const result = await a.testConnection();
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("API_KEY_MISSING");
    expect(called).toBe(false);
    expect(result.error).toContain("GROQ_API_KEY");
  });

  it("lists models from /models", async () => {
    const a = adapter(async () => jsonResponse({ data: [{ id: "b-model" }, { id: "a-model" }, { id: "b-model" }] }));
    await expect(a.listModels()).resolves.toEqual(["a-model", "b-model"]);
  });

  it("parses chat completions including usage and tool calls", async () => {
    let sentBody: Record<string, unknown> | null = null;
    const a = adapter(async (_input, init) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        choices: [{
          finish_reason: "tool_calls",
          message: {
            content: "I will inspect the project.",
            tool_calls: [{ function: { name: "read_file", arguments: "{\"path\":\"src/app.tsx\"}" } }],
          },
        }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      });
    });
    const result = await a.chatCompletion({
      model: "llama-3.3-70b-versatile",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "read_file", description: "Read a file", schema: { type: "object" } }],
      maxTokens: 512,
      temperature: 0.2,
    });
    expect(result.content).toBe("I will inspect the project.");
    expect(result.toolCalls).toEqual([{ name: "read_file", arguments: { path: "src/app.tsx" } }]);
    expect(result.tokenInput).toBe(12);
    expect(result.tokenOutput).toBe(8);
    expect(sentBody).toBeTruthy();
    const body = sentBody as unknown as Record<string, unknown>;
    expect(body.max_tokens).toBe(512);
    expect(Array.isArray(body.tools)).toBe(true);
  });

  it("parses SSE streaming chunks including streamed tool calls", async () => {
    const sse = [
      "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}",
      "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}",
      "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"write_file\",\"arguments\":\"{\\\"path\\\":\"}}]}}]}",
      "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"a.ts\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":2}}",
      "data: [DONE]",
    ].join("\n");
    const a = adapter(async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }));
    const result = await a.chatCompletion({ model: "m", messages: [{ role: "user", content: "go" }], stream: true });
    expect(result.content).toBe("Hello");
    expect(result.finishReason).toBe("tool_calls");
    expect(result.toolCalls).toEqual([{ name: "write_file", arguments: { path: "a.ts" } }]);
    expect(result.tokenInput).toBe(3);
    expect(result.tokenOutput).toBe(2);
  });

  it("rejects non-JSON completions with PROVIDER_BAD_RESPONSE", async () => {
    const a = adapter(async () => new Response("<html>oops</html>", { status: 200 }));
    await expect(a.chatCompletion({ model: "m", messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({
      code: "PROVIDER_BAD_RESPONSE",
    });
  });

  it("redactSecret removes bearer tokens and literal secret values", () => {
    expect(redactSecret("Authorization: Bearer abc.def-123 key=my-secret-value", "my-secret-value")).toBe("Authorization: Bearer [REDACTED] key=[REDACTED]");
  });
});

describe("custom provider SSRF base URL validation", () => {
  it("accepts HTTPS remote and HTTP loopback endpoints", () => {
    expect(validateProviderBaseUrl("https://api.groq.com/openai/v1/")).toBe("https://api.groq.com/openai/v1");
    expect(validateProviderBaseUrl("http://localhost:11434/v1")).toBe("http://localhost:11434/v1");
    expect(validateProviderBaseUrl("http://127.0.0.1:8000/v1")).toBe("http://127.0.0.1:8000/v1");
    expect(validateProviderBaseUrl("http://[::1]:11434/v1")).toBe("http://[::1]:11434/v1");
  });

  it("rejects plain HTTP remote addresses", () => {
    expect(() => validateProviderBaseUrl("http://api.example.com/v1")).toThrow(ProviderError);
    expect(() => validateProviderBaseUrl("http://api.example.com/v1")).toThrow(/HTTPS/);
  });

  it("rejects private IPs, metadata and internal hostnames", () => {
    for (const url of [
      "http://10.0.0.5/v1",
      "http://192.168.1.10:8000/v1",
      "http://172.16.0.2/v1",
      "http://169.254.169.254/latest/meta-data",
      "https://169.254.169.254/latest/meta-data",
      "http://metadata.google.internal/computeMetadata/v1",
      "https://service.internal/v1",
      "https://printer.local/v1",
      "http://100.100.100.200/latest/meta-data",
      "https://[fd00::1]/v1",
    ]) {
      expect(() => validateProviderBaseUrl(url), url).toThrow(ProviderError);
    }
  });

  it("rejects malformed URLs, embedded credentials, query strings and non-http schemes", () => {
    for (const url of ["", "not a url", "ftp://example.com/v1", "https://user:pass@example.com/v1", "https://example.com/v1?x=1", "https://example.com/v1#frag"]) {
      expect(() => validateProviderBaseUrl(url), url).toThrow(ProviderError);
    }
  });
});

describe("custom provider env checker is presence-only", () => {
  it("reports presence without exposing values", () => {
    const env = { GROQ_API_KEY: "super-secret-groq-key", TOGETHER_API_KEY: "" };
    expect(isConfigured("GROQ_API_KEY", (name) => env[name as keyof typeof env])).toBe(true);
    expect(isConfigured("TOGETHER_API_KEY", (name) => env[name as keyof typeof env])).toBe(false);
    expect(isConfigured("NOT A VAR", () => "x")).toBe(false);
    const presence = envPresence(["GROQ_API_KEY", "DEEPSEEK_API_KEY"], (name) => env[name as keyof typeof env]);
    expect(presence).toEqual([
      { name: "GROQ_API_KEY", configured: true },
      { name: "DEEPSEEK_API_KEY", configured: false },
    ]);
    expect(JSON.stringify(presence)).not.toContain("super-secret-groq-key");
  });

  it("contains no exported value getter", () => {
    for (const name of Object.keys(envChecker)) {
      expect(name).not.toMatch(/getValue|getSecret|readKey|requireConfigured/i);
    }
    const source = readFileSync(fileURLToPath(new URL("../env/env-checker.ts", import.meta.url)), "utf8");
    expect(source).not.toContain("process.env");
    expect(source).not.toMatch(/export\s+function\s+\w*(value|secret|key)\w*\s*\(/i);
  });

  it("every env module file avoids direct process.env access", () => {
    const dir = fileURLToPath(new URL("../env", import.meta.url));
    for (const file of readdirSync(dir)) {
      const content = readFileSync(join(dir, file), "utf8");
      expect(content).not.toContain("process.env");
    }
  });
});
