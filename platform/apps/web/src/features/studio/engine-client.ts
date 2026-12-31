import { createHmac } from "node:crypto";
import { AppError, type AuthContext, type ErrorCode } from "@getlayers/shared";
import { readEnv } from "@getlayers/shared/env";

export interface StudioEngineConfig {
  baseUrl: string;
  jwtSecret: string;
  requestTimeoutMs: number;
  streamTimeoutMs: number;
}

export interface StudioEngineClaimsOptions {
  projectId?: string;
  sessionId?: string;
  isAdmin?: boolean;
  ttlSeconds?: number;
}

export interface StudioSseEvent {
  event: string;
  data: unknown;
}

/**
 * Server-only configuration for the FastAPI Studio engine. Both the base URL
 * and the shared HS256 secret must be present to activate the Python engine;
 * otherwise callers use the documented TypeScript emergency bridge.
 */
export function getStudioEngineConfig(): StudioEngineConfig | null {
  const baseUrl = readEnv("STUDIO_ENGINE_URL")?.replace(/\/$/, "");
  const jwtSecret = readEnv("STUDIO_ENGINE_JWT_SECRET");
  if (!baseUrl || !jwtSecret) return null;
  const requestTimeout = Number(readEnv("STUDIO_ENGINE_REQUEST_TIMEOUT_MS") ?? 60_000);
  const streamTimeout = Number(readEnv("STUDIO_ENGINE_STREAM_TIMEOUT_MS") ?? 300_000);
  return {
    baseUrl,
    jwtSecret,
    requestTimeoutMs: Number.isFinite(requestTimeout) ? requestTimeout : 60_000,
    streamTimeoutMs: Number.isFinite(streamTimeout) ? streamTimeout : 300_000,
  };
}

export function isStudioEngineConfigured(): boolean {
  return getStudioEngineConfig() !== null;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** Signs the short-lived HS256 service token accepted by studio_engine.api.deps. */
export function signStudioEngineJwt(claims: Record<string, unknown>, secret: string, ttlSeconds = 300): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64Url(JSON.stringify({ ...claims, iat: now, exp: now + Math.max(30, ttlSeconds) }));
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

export function buildStudioEngineToken(auth: Pick<AuthContext, "orgId" | "userId" | "isPlatformAdmin">, options: StudioEngineClaimsOptions = {}): string {
  const config = getStudioEngineConfig();
  if (!config) throw new AppError("SERVICE_UNAVAILABLE", "Studio engine is not configured.", 503);
  return signStudioEngineJwt(
    {
      org_id: auth.orgId,
      user_id: auth.userId,
      ...(options.projectId ? { project_id: options.projectId } : {}),
      ...(options.sessionId ? { session_id: options.sessionId } : {}),
      is_admin: options.isAdmin ?? auth.isPlatformAdmin,
    },
    config.jwtSecret,
    options.ttlSeconds ?? 300,
  );
}

export const SAFE_ENGINE_CODES: ErrorCode[] = ["FORBIDDEN", "UNAUTHENTICATED", "NOT_FOUND", "VALIDATION_ERROR", "ENTITLEMENT_REQUIRED", "SANDBOX_UNAVAILABLE", "STUDIO_CANCELLED", "AGENT_FAILED", "SERVICE_UNAVAILABLE", "CONFLICT", "PROHIBITED_OPERATION", "MODEL_DISABLED", "MODEL_NOT_AVAILABLE", "PROVIDER_NOT_CONFIGURED"];
export function safeEngineError(status: number, raw: unknown): AppError {
  let rawCode = "AGENT_FAILED";
  let message = "The Studio engine could not complete the request.";
  if (raw && typeof raw === "object" && "error" in raw) {
    const nested = (raw as { error?: unknown }).error;
    if (nested && typeof nested === "object") {
      const record = nested as { code?: unknown; message?: unknown };
      if (typeof record.code === "string" && record.code.trim()) rawCode = record.code.trim().slice(0, 80);
      if (typeof record.message === "string" && record.message.trim()) message = record.message.trim().slice(0, 400);
    }
  }
  let code: ErrorCode = (SAFE_ENGINE_CODES as string[]).includes(rawCode) ? (rawCode as ErrorCode) : "AGENT_FAILED";
  if (status === 401 || status === 403) {
    code = rawCode === "UNAUTHENTICATED" ? "UNAUTHENTICATED" : "FORBIDDEN";
    if (status === 401) message = "Studio engine authorization failed.";
  } else if (status === 404) {
    code = "NOT_FOUND";
    message = "The requested Studio resource was not found.";
  } else if (status === 402) {
    code = "ENTITLEMENT_REQUIRED";
  } else if (status === 503) {
    code = code === "SANDBOX_UNAVAILABLE" ? "SANDBOX_UNAVAILABLE" : "SERVICE_UNAVAILABLE";
  }
  return new AppError(code, message, status >= 400 && status <= 599 ? status : 502);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, externalSignal?: AbortSignal | null): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}

export interface EngineRequestInput {
  path: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  projectId?: string;
  sessionId?: string;
  isAdmin?: boolean;
  signal?: AbortSignal | null;
  timeoutMs?: number;
  /** Returns the raw Response for SSE streams or custom status handling. */
  raw?: boolean;
}

export async function studioEngineRequest(auth: Pick<AuthContext, "orgId" | "userId" | "isPlatformAdmin">, input: EngineRequestInput): Promise<Response> {
  const config = getStudioEngineConfig();
  if (!config) throw new AppError("SERVICE_UNAVAILABLE", "Studio engine is not configured.", 503);
  const token = buildStudioEngineToken(auth, {
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.isAdmin !== undefined ? { isAdmin: input.isAdmin } : {}),
  });
  const path = input.path.startsWith("/") ? input.path : `/${input.path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json, text/event-stream",
  };
  let body: string | undefined;
  if (input.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(input.body);
  }
  try {
    const response = await fetchWithTimeout(
      `${config.baseUrl}${path}`,
      { method: input.method ?? "GET", headers, ...(body !== undefined ? { body } : {}) },
      input.timeoutMs ?? config.requestTimeoutMs,
      input.signal,
    );
    if (input.raw || response.ok) return response;
    const parsed = await response.json().catch(() => null);
    throw safeEngineError(response.status, parsed);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
      throw new AppError("SERVICE_UNAVAILABLE", "The Studio engine took too long to respond. Please retry.", 504);
    }
    throw new AppError("SERVICE_UNAVAILABLE", "Studio engine is temporarily unavailable. Please retry.", 503);
  }
}

export async function studioEngineJson<T>(auth: Pick<AuthContext, "orgId" | "userId" | "isPlatformAdmin">, input: EngineRequestInput): Promise<T> {
  const response = await studioEngineRequest(auth, input);
  return (await response.json()) as T;
}

export async function* iterateStudioSse(response: Response): AsyncGenerator<StudioSseEvent> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const raw = buffer.slice(0, boundary).replace(/\r\n/g, "\n");
        buffer = buffer.slice(boundary + 2);
        const event = parseSseBlock(raw);
        if (event) yield event;
        boundary = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) {
      const event = parseSseBlock(buffer.replace(/\r\n/g, "\n"));
      if (event) yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

function parseSseBlock(raw: string): StudioSseEvent | null {
  const lines = raw.split("\n");
  let event = "message";
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("event:")) event = line.slice(6).trim() || "message";
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) as unknown };
  } catch {
    return { event, data: { text: dataLines.join("\n") } };
  }
}

export function encodeSse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/** Admin-only best-effort profile sync used by the existing model admin hook. */
export async function syncStudioEngineProfiles(profiles: Array<Record<string, unknown>>): Promise<boolean> {
  if (!isStudioEngineConfigured() || profiles.length === 0) return false;
  try {
    await studioEngineJson(
      { orgId: "platform", userId: "system", isPlatformAdmin: true },
      { path: "/api/v1/internal/profiles/sync", method: "POST", body: { profiles }, isAdmin: true },
    );
    return true;
  } catch {
    return false;
  }
}

function providerApiKeyEnv(provider: string): string {
  switch (provider.toLowerCase()) {
    case "openai":
      return "OPENAI_API_KEY";
    case "anthropic":
      return "ANTHROPIC_API_KEY";
    case "groq":
      return "GROQ_API_KEY";
    case "google":
    case "gemini":
      return "GEMINI_API_KEY";
    default:
      return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
  }
}

/** Best-effort admin model hook: maps the enabled/default registry model to the studio-engine profiles. */
export async function syncStudioEngineModel(model: {
  id: string;
  provider: string;
  model_id: string;
  display_name: string;
  is_enabled: boolean;
  max_tokens_per_run: number;
  base_url?: string | null;
  api_key_env_var?: string | null;
  cost_per_1k_input?: number | null;
  cost_per_1k_output?: number | null;
}): Promise<boolean> {
  if (!isStudioEngineConfigured()) return false;
  const isLocal = model.provider === "getlayers" || model.provider === "local";
  const resolvedEnv = isLocal
    ? "STUDIO_ENGINE_CODING_API_KEY"
    : (model.api_key_env_var?.trim() || providerApiKeyEnv(model.provider));
  const common = {
    display_name: model.display_name,
    provider: isLocal ? "local" : model.provider,
    model_id: isLocal ? "studio-local-coding" : model.model_id,
    base_url: isLocal ? null : (model.base_url?.trim() || null),
    api_key_env_var: resolvedEnv,
    max_context_tokens: Math.max(8192, Number(model.max_tokens_per_run) || 12000),
    max_output_tokens: Math.min(8192, Math.max(1024, Number(model.max_tokens_per_run) || 4096)),
    cost_per_1k_input: Number(model.cost_per_1k_input ?? 0),
    cost_per_1k_output: Number(model.cost_per_1k_output ?? 0),
    supports_tools: true,
    supports_streaming: true,
    supports_json_mode: true,
    is_enabled: model.is_enabled,
    source_model_config_id: model.id,
  };
  return syncStudioEngineProfiles(["coding", "chat", "reasoning", "fast"].map((profile_key) => ({ profile_key, ...common })));
}

/** Admin-only best-effort template index hook used by template ingestion. */
export async function indexTemplateInStudioEngine(input: {
  templateId: string;
  version: number;
  files: Array<{ path: string; content: string }>;
}): Promise<boolean> {
  if (!isStudioEngineConfigured()) return false;
  try {
    const files = Object.fromEntries(input.files.map((file) => [file.path, file.content]));
    await studioEngineJson(
      { orgId: "platform", userId: "system", isPlatformAdmin: true },
      { path: `/api/v1/templates/${encodeURIComponent(input.templateId)}/index`, method: "POST", body: { version: input.version, files }, isAdmin: true },
    );
    return true;
  } catch {
    return false;
  }
}
