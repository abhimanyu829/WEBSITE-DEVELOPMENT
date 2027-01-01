import { lookup } from "node:dns/promises";
import { readEnv } from "@getlayers/shared/env";
import { ProviderError, redactSecret } from "../errors";
import type {
  CustomProviderAdapter,
  CustomProviderChatInput,
  CustomProviderChatResult,
  CustomProviderConfig,
  CustomProviderRuntimeDeps,
  CustomProviderTestResult,
  FetchLike,
} from "../types";

const DEFAULT_TIMEOUT_MS = 35_000;
const DEFAULT_MAX_RETRIES = 1;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const CORE_ENV_ALLOWED_HOSTS: Readonly<Record<string, readonly string[]>> = {
  OPENAI_API_KEY: ["api.openai.com"],
  ANTHROPIC_API_KEY: ["api.anthropic.com"],
  GOOGLE_AI_API_KEY: ["generativelanguage.googleapis.com"],
  OPENROUTER_API_KEY: ["openrouter.ai"],
  GROQ_API_KEY: ["api.groq.com"],
  TOGETHER_API_KEY: ["api.together.xyz"],
  DEEPSEEK_API_KEY: ["api.deepseek.com"],
  XAI_API_KEY: ["api.x.ai"],
  FIREWORKS_API_KEY: ["api.fireworks.ai"],
  PERPLEXITY_API_KEY: ["api.perplexity.ai"],
  CEREBRAS_API_KEY: ["api.cerebras.ai"],
};

async function readTextCapped(response: Response, maxBytes: number, providerKey: string): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ProviderError("PROVIDER_BAD_RESPONSE", providerKey, `${providerKey} response exceeded maximum allowed size.`);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

const CUSTOM_PROVIDER_ENV_ALLOWLIST = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_AI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "TOGETHER_API_KEY",
  "DEEPSEEK_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "PERPLEXITY_API_KEY",
  "CEREBRAS_API_KEY",
  "OLLAMA_API_KEY",
]);

const CUSTOM_API_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,62}_API_KEY$/;
const FORBIDDEN_ENV_PREFIXES = [
  "SUPABASE_",
  "CLERK_",
  "RAZORPAY_",
  "STRIPE_",
  "CLOUDFLARE_",
  "GITHUB_",
  "VERCEL_",
  "DAYTONA_",
  "E2B_",
  "MODAL_",
  "NAMECHEAP_",
  "PORKBUN_",
  "UPSTASH_",
  "RESEND_",
  "SENTRY_",
  "CONNECTOR_",
  "AGENT_",
  "PREVIEW_",
  "MCP_",
  "CRON_",
  "SECURITY_",
  "ADMIN_",
  "PLATFORM_",
  "AWS_",
  "GOOGLE_CLOUD_",
  "FIREBASE_",
  "TWILIO_",
  "BILLING_",
  "TRANSACTIONAL_",
  "ACME_",
  "GVISOR_",
  "REDIS_",
  "WORKER_",
  "LOAD_BALANCER_",
  "DATABASE_",
  "POSTGRES_",
  "NEXT_PUBLIC_",
];

/**
 * Allows built-in LLM provider env vars and custom `*_API_KEY` env var names
 * while blocking non-LLM infrastructure credentials from ever being bound to a
 * model provider endpoint.
 */
export function isAllowedProviderEnvVarName(name: string): boolean {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return false;
  if (CUSTOM_PROVIDER_ENV_ALLOWLIST.has(trimmed)) return true;
  if (!CUSTOM_API_KEY_PATTERN.test(trimmed)) return false;
  return !FORBIDDEN_ENV_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (octets.some((part) => part > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && octets[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function embeddedIpv4FromIpv6(host: string): [number, number, number, number] | null {
  const dotted = host.match(/^(?:::ffff:|::)(?:0:)*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i);
  if (dotted) return [Number(dotted[1]), Number(dotted[2]), Number(dotted[3]), Number(dotted[4])];
  const hex = host.match(/^(?:::ffff:|::)(?:0:)*([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff];
  }
  return null;
}

function isPrivateOrReservedHost(hostname: string, allowLoopback = false): boolean {
  const host = stripBrackets(hostname.toLowerCase()).replace(/\.+$/, "");
  if (!host) return true;
  if (host === "0.0.0.0" || host === "::") return true;
  if (host === "::1") return !allowLoopback;
  if (host === "169.254.169.254" || host === "100.100.100.200" || host === "metadata.google.internal" || host === "metadata.google") return true;
  if (host.endsWith(".internal") || host.endsWith(".local") || host.endsWith(".localhost") || host.includes(".internal.") || host === "localhost") return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map((part) => Number(part)) as [number, number, number, number];
    if (isBlockedIpv4(octets)) return true;
    if (octets[0] === 127 && (!allowLoopback || host !== "127.0.0.1")) return true;
  }
  if (host.includes(":")) {
    const mapped = embeddedIpv4FromIpv6(host);
    if (mapped && isBlockedIpv4(mapped)) return true;
    if (mapped && mapped[0] === 127 && !allowLoopback) return true;
    // Block non-global IPv6 ranges (including Teredo 2001::/32).
    if (/^(fc|fd|fe80|ff)/i.test(host)) return true;
    if (/^(2001:db8|2001:0?:|2001:10|2001:2|64:ff9b|100::|2002:)/i.test(host)) return true;
    if (!/^[23][0-9a-f]{3}:/i.test(host)) return true;
  }
  return false;
}

async function assertResolvedHostAllowed(url: URL, providerKey: string): Promise<void> {
  const host = stripBrackets(url.hostname.toLowerCase()).replace(/\.+$/, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) return; // already validated literal
  let answers: Array<{ address: string }>;
  try {
    answers = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ProviderError("BASE_URL_BLOCKED", providerKey, "Could not resolve provider hostname safely.");
  }
  if (!answers || answers.length === 0) {
    throw new ProviderError("BASE_URL_BLOCKED", providerKey, "Provider hostname did not resolve to any address.");
  }
  for (const answer of answers) {
    if (isPrivateOrReservedHost(answer.address, false)) {
      throw new ProviderError("BASE_URL_BLOCKED", providerKey, "Provider hostname resolves to a private, link-local or cloud metadata address and is blocked.");
    }
  }
}

/**
 * SSRF prevention: remote providers must use HTTPS; HTTP is allowed only for
 * localhost/127.0.0.1/::1 (Ollama/vLLM/LM Studio). Private IPs, link-local,
 * cloud metadata hosts and embedded credentials are rejected.
 */
export function validateProviderBaseUrl(baseUrl: string, providerKey = "custom"): string {
  const raw = String(baseUrl ?? "").trim();
  if (!raw || raw.length > 500) {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "Base URL is required and must be at most 500 characters.");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "Base URL is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "Base URL must use https (or http only for localhost/127.0.0.1/::1).");
  }
  if (url.username || url.password) {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "Base URL must not contain embedded credentials.");
  }
  if (url.search || url.hash) {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "Base URL must not contain query strings or fragments.");
  }
  const host = stripBrackets(url.hostname.toLowerCase());
  const isLocalhost = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (isPrivateOrReservedHost(url.hostname) && !isLocalhost) {
    throw new ProviderError("BASE_URL_BLOCKED", providerKey, "Base URL targets a private, link-local or cloud metadata address and is blocked.");
  }
  if (url.protocol === "http:" && !isLocalhost) {
    throw new ProviderError("BASE_URL_INVALID", providerKey, "HTTP base URLs are allowed only for localhost, 127.0.0.1 or ::1. Use HTTPS for remote providers.");
  }
  if (isLocalhost && url.protocol === "https:" && host !== "localhost") {
    // HTTPS loopback is not useful for typical self-hosted endpoints but not unsafe; keep allowed.
  }
  return raw.replace(/\/+$/, "");
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function contentFromMessage(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") return (part as { text: string }).text;
        return "";
      })
      .join("");
  }
  return "";
}

export class OpenAICompatibleAdapter implements CustomProviderAdapter {
  readonly providerKey: string;
  readonly baseUrl: string;
  readonly apiKeyEnvVar: string;
  private readonly config: CustomProviderConfig;
  private readonly envLookup: (name: string) => string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(config: CustomProviderConfig, deps: CustomProviderRuntimeDeps = {}) {
    this.providerKey = config.provider_key;
    const rawEnvVar = typeof config.api_key_env_var === "string" ? config.api_key_env_var.trim() : "";
    const hasInlineKey = typeof config.api_key === "string" && config.api_key.trim().length > 0;
    const hasCustomHeaders = Boolean(config.custom_headers && Object.keys(config.custom_headers).length > 0);
    if (rawEnvVar && !isAllowedProviderEnvVarName(rawEnvVar)) {
      throw new ProviderError("PROVIDER_ERROR", this.providerKey, "Unsupported provider API key environment variable.");
    }
    if (!rawEnvVar && !hasInlineKey && !hasCustomHeaders) {
      throw new ProviderError("API_KEY_MISSING", this.providerKey, "Configure an API key, custom auth header, or env var name.");
    }
    this.apiKeyEnvVar = rawEnvVar;
    this.config = config;
    this.baseUrl = validateProviderBaseUrl(config.base_url, config.provider_key);
    const allowedHosts = this.apiKeyEnvVar ? CORE_ENV_ALLOWED_HOSTS[this.apiKeyEnvVar] : undefined;
    if (allowedHosts && !hasInlineKey) {
      const host = stripBrackets(new URL(this.baseUrl).hostname.toLowerCase()).replace(/\.+$/, "");
      if (!allowedHosts.includes(host)) {
        throw new ProviderError("BASE_URL_BLOCKED", this.providerKey, `Core credential ${this.apiKeyEnvVar} cannot be sent to host "${host}".`);
      }
    }
    this.envLookup = deps.envLookup ?? readEnv;
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input as string, init));
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const configuredTimeout = Number(config.timeout_ms ?? DEFAULT_TIMEOUT_MS);
    this.timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 1000 ? Math.min(configuredTimeout, 600_000) : DEFAULT_TIMEOUT_MS;
    const configuredRetries = Number(config.max_retries ?? DEFAULT_MAX_RETRIES);
    this.maxRetries = Number.isFinite(configuredRetries) ? Math.max(0, Math.min(5, Math.trunc(configuredRetries))) : DEFAULT_MAX_RETRIES;
  }

  private getApiKey(): string | null {
    if (typeof this.config.api_key === "string" && this.config.api_key.trim().length > 0) {
      return this.config.api_key.trim();
    }
    if (this.apiKeyEnvVar) {
      const value = this.envLookup(this.apiKeyEnvVar);
      if (typeof value === "string" && value.trim().length > 0) {
        return value.trim();
      }
      if (this.config.custom_headers && Object.keys(this.config.custom_headers).length > 0) {
        return null;
      }
      throw new ProviderError("API_KEY_MISSING", this.providerKey, `Required environment variable ${this.apiKeyEnvVar} is not configured.`);
    }
    if (this.config.custom_headers && Object.keys(this.config.custom_headers).length > 0) {
      return null;
    }
    throw new ProviderError("API_KEY_MISSING", this.providerKey, "Provider API key is not configured.");
  }

  private redactAllSecrets(message: string, apiKey: string | null): string {
    let out = apiKey ? redactSecret(message, apiKey) : message;
    if (this.config.custom_headers) {
      for (const val of Object.values(this.config.custom_headers)) {
        if (val && val.length >= 4) out = redactSecret(out, val);
      }
    }
    return out;
  }

  private async request(input: {
    path: string;
    method: "GET" | "POST";
    body?: Record<string, unknown>;
    accept?: string;
  }): Promise<{ text: string; httpStatus: number; latencyMs: number; apiKey: string }> {
    const apiKey = this.getApiKey();
    const url = `${this.baseUrl}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;
    await assertResolvedHostAllowed(new URL(url), this.providerKey);
    const headers: Record<string, string> = {
      Accept: input.accept ?? "application/json",
      "Content-Type": "application/json",
    };
    if (this.config.custom_headers) {
      for (const [key, val] of Object.entries(this.config.custom_headers)) {
        if (key && val && !["host", "content-length", "transfer-encoding", "connection", "cookie"].includes(key.toLowerCase())) {
          headers[key] = val;
        }
      }
    }
    if (apiKey && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    let lastError: ProviderError | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const started = Date.now();
      try {
        const response = await this.fetchImpl(url, {
          method: input.method,
          headers,
          ...(input.body ? { body: JSON.stringify(input.body) } : {}),
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await readTextCapped(response, MAX_RESPONSE_BYTES, this.providerKey).catch((err) => {
          if (err instanceof ProviderError) throw err;
          return "";
        });
        const latencyMs = Date.now() - started;
        if (!response.ok) {
          const safeDetail = this.redactAllSecrets(text.slice(0, 400), apiKey).trim();
          const code =
            response.status === 401 || response.status === 403
              ? "PROVIDER_UNAUTHORIZED"
              : response.status === 429
                ? "PROVIDER_RATE_LIMITED"
                : "PROVIDER_ERROR";
          const error = new ProviderError(
            code,
            this.providerKey,
            `${this.providerKey} returned HTTP ${response.status}${safeDetail ? `: ${safeDetail}` : "."}`,
            { httpStatus: response.status, retryable: response.status >= 500 },
          );
          if (error.retryable && attempt < this.maxRetries) {
            lastError = error;
            await this.sleep(Math.min(250 * (attempt + 1), 1000));
            continue;
          }
          throw error;
        }
        return { text, httpStatus: response.status, latencyMs, apiKey: apiKey ?? "" };
      } catch (error) {
        if (error instanceof ProviderError) {
          if (error.retryable && attempt < this.maxRetries) {
            lastError = error;
            await this.sleep(Math.min(250 * (attempt + 1), 1000));
            continue;
          }
          throw error;
        }
        const maybe = error as { name?: string; message?: string };
        const timedOut = maybe?.name === "TimeoutError" || maybe?.name === "AbortError";
        const wrapped = new ProviderError(
          timedOut ? "PROVIDER_TIMEOUT" : "PROVIDER_ERROR",
          this.providerKey,
          timedOut
            ? `${this.providerKey} did not respond within ${this.timeoutMs}ms.`
            : `${this.providerKey} request failed: ${this.redactAllSecrets(maybe?.message ?? "network error", apiKey)}`,
          { retryable: true },
        );
        if (attempt < this.maxRetries) {
          lastError = wrapped;
          await this.sleep(Math.min(250 * (attempt + 1), 1000));
          continue;
        }
        throw wrapped;
      }
    }
    throw lastError ?? new ProviderError("PROVIDER_ERROR", this.providerKey, `${this.providerKey} request failed.`);
  }

  async testConnection(): Promise<CustomProviderTestResult> {
    const started = Date.now();
    try {
      const result = await this.request({ path: "/models", method: "GET" });
      return { ok: true, latencyMs: result.latencyMs, httpStatus: result.httpStatus };
    } catch (error) {
      const providerError = error instanceof ProviderError ? error : new ProviderError("PROVIDER_ERROR", this.providerKey, "Connection test failed.");
      const activeKey = typeof this.config.api_key === "string" && this.config.api_key.trim() ? this.config.api_key.trim() : this.apiKeyEnvVar ? this.envLookup(this.apiKeyEnvVar) ?? null : null;
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: this.redactAllSecrets(providerError.message, activeKey),
        errorCode: providerError.code,
        ...(providerError.httpStatus !== undefined ? { httpStatus: providerError.httpStatus } : {}),
      };
    }
  }

  async listModels(): Promise<string[]> {
    const result = await this.request({ path: "/models", method: "GET" });
    let parsed: unknown;
    try {
      parsed = result.text ? JSON.parse(result.text) : {};
    } catch {
      throw new ProviderError("PROVIDER_BAD_RESPONSE", this.providerKey, `${this.providerKey} returned a non-JSON model list.`);
    }
    const record = parsed && typeof parsed === "object" ? (parsed as { data?: unknown; models?: unknown }) : {};
    const source = Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [];
    const ids = new Set<string>();
    for (const entry of source) {
      if (typeof entry === "string") ids.add(entry);
      else if (entry && typeof entry === "object") {
        const id = (entry as { id?: unknown; name?: unknown }).id ?? (entry as { name?: unknown }).name;
        if (typeof id === "string" && id.trim()) ids.add(id.trim());
      }
    }
    return [...ids].sort((a, b) => a.localeCompare(b));
  }

  async chatCompletion(input: CustomProviderChatInput): Promise<CustomProviderChatResult> {
    const messages = input.messages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.name ? { name: message.name } : {}),
      ...(message.tool_calls && message.tool_calls.length > 0 ? { tool_calls: message.tool_calls } : {}),
    }));
    const body: Record<string, unknown> = {
      model: input.model,
      messages,
      ...(input.maxTokens !== undefined ? { max_tokens: Math.max(1, Math.trunc(input.maxTokens)) } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.stream === true ? { stream: true } : {}),
      ...(input.responseFormat ? { response_format: input.responseFormat } : {}),
    };
    if (input.tools && input.tools.length > 0) {
      body.tools = input.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.schema,
        },
      }));
    }
    const result = await this.request({
      path: "/chat/completions",
      method: "POST",
      body,
      accept: input.stream === true ? "text/event-stream" : "application/json",
    });
    if (input.stream === true) return this.parseStream(result.text, input);
    return this.parseCompletion(result.text, input);
  }

  private parseCompletion(text: string, input: CustomProviderChatInput): CustomProviderChatResult {
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new ProviderError("PROVIDER_BAD_RESPONSE", this.providerKey, `${this.providerKey} returned a non-JSON chat completion response.`);
    }
    const root = parsed && typeof parsed === "object" ? (parsed as { choices?: unknown[]; usage?: Record<string, unknown> }) : {};
    const choices = Array.isArray(root.choices) ? root.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
    if (!first) throw new ProviderError("PROVIDER_BAD_RESPONSE", this.providerKey, `${this.providerKey} returned an empty chat completion response.`);
    const message = first.message && typeof first.message === "object" ? (first.message as Record<string, unknown>) : {};
    const content = contentFromMessage(message.content);
    const rawToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const toolCalls = rawToolCalls
      .map((raw) => {
        if (!raw || typeof raw !== "object") return null;
        const record = raw as { function?: { name?: unknown; arguments?: unknown }; name?: unknown; arguments?: unknown };
        const name = String(record.function?.name ?? record.name ?? "");
        if (!name) return null;
        return { name, arguments: parseArguments(record.function?.arguments ?? record.arguments) };
      })
      .filter((entry): entry is { name: string; arguments: unknown } => entry !== null);
    if (!content && toolCalls.length === 0) {
      throw new ProviderError("PROVIDER_BAD_RESPONSE", this.providerKey, `${this.providerKey} returned an empty response.`);
    }
    const usage = root.usage ?? {};
    const promptFallback = estimateTokens(input.messages.map((message) => message.content).join("\n"));
    const tokenInput = Number(usage.prompt_tokens ?? usage.input_tokens ?? promptFallback);
    const tokenOutput = Number(usage.completion_tokens ?? usage.output_tokens ?? estimateTokens(content));
    return {
      content,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      tokenInput: Number.isFinite(tokenInput) ? tokenInput : 0,
      tokenOutput: Number.isFinite(tokenOutput) ? tokenOutput : estimateTokens(content),
      finishReason: String(first.finish_reason ?? "stop"),
    };
  }

  private parseStream(text: string, input: CustomProviderChatInput): CustomProviderChatResult {
    let content = "";
    let finishReason = "stop";
    const toolCalls = new Map<number, { name: string; arguments: string }>();
    let tokenInput = 0;
    let tokenOutput = 0;
    const chunks = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const line of chunks) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }
      const root = parsed && typeof parsed === "object" ? (parsed as { choices?: unknown[]; usage?: Record<string, unknown> }) : {};
      if (root.usage) {
        const inTokens = Number(root.usage.prompt_tokens ?? root.usage.input_tokens ?? 0);
        const outTokens = Number(root.usage.completion_tokens ?? root.usage.output_tokens ?? 0);
        if (Number.isFinite(inTokens)) tokenInput = inTokens;
        if (Number.isFinite(outTokens)) tokenOutput = outTokens;
      }
      const choice = Array.isArray(root.choices) && root.choices[0] && typeof root.choices[0] === "object" ? (root.choices[0] as Record<string, unknown>) : null;
      if (!choice) continue;
      if (typeof choice.finish_reason === "string" && choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta && typeof choice.delta === "object" ? (choice.delta as Record<string, unknown>) : {};
      content += contentFromMessage(delta.content);
      const deltaTools = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (const raw of deltaTools) {
        if (!raw || typeof raw !== "object") continue;
        const record = raw as { index?: unknown; function?: { name?: unknown; arguments?: unknown } };
        const index = Number(record.index ?? 0);
        const current = toolCalls.get(index) ?? { name: "", arguments: "" };
        if (typeof record.function?.name === "string" && record.function.name) current.name += record.function.name;
        if (typeof record.function?.arguments === "string") current.arguments += record.function.arguments;
        toolCalls.set(index, current);
      }
    }
    if (!content && toolCalls.size === 0) {
      throw new ProviderError("PROVIDER_BAD_RESPONSE", this.providerKey, `${this.providerKey} returned an empty streamed response.`);
    }
    const parsedTools = [...toolCalls.values()]
      .filter((entry) => entry.name)
      .map((entry) => ({ name: entry.name, arguments: parseArguments(entry.arguments) }));
    const promptFallback = estimateTokens(input.messages.map((message) => message.content).join("\n"));
    return {
      content,
      ...(parsedTools.length > 0 ? { toolCalls: parsedTools } : {}),
      tokenInput: tokenInput || promptFallback,
      tokenOutput: tokenOutput || estimateTokens(content),
      finishReason,
    };
  }
}
