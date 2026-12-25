import { getRequestId } from "@getlayers/observability";
import { AppError, errorResponse, isAppError } from "@getlayers/shared";
import type { ZodSchema } from "zod";
import { logEvent } from "./logger";

const DEFAULT_MAX_BODY_BYTES = 1_000_000;

/** Reads a request body as UTF-8 with a hard byte cap (413 on overflow). */
export async function readBodyText(request: Request, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AppError("VALIDATION_ERROR", "Request body is too large.", 413, { code: "BODY_TOO_LARGE", maxBytes });
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError("VALIDATION_ERROR", "Request body is too large.", 413, { code: "BODY_TOO_LARGE", maxBytes });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function readJson<T>(request: Request, schema: ZodSchema<T>, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<T> {
  const text = await readBodyText(request, maxBytes);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Request validation failed.",
      400,
      parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  return parsed.data;
}

export function jsonOk<T>(data: T, status = 200): Response {
  return Response.json({ data }, { status });
}

/**
 * Single API error boundary. Known AppErrors are logged at warn with code and
 * status; unexpected errors are logged at error with stack and the request
 * correlation id, then returned as a generic INTERNAL_ERROR.
 */
export function handleApiError(error: unknown, requestId?: string): Response {
  const rid = requestId ?? getRequestId();
  if (isAppError(error)) {
    logEvent("warn", "api.error", {
      ...(rid ? { requestId: rid } : {}),
      code: error.code,
      status: error.status,
      error: error.message,
    });
  } else {
    logEvent("error", "api.unhandled_error", {
      ...(rid ? { requestId: rid } : {}),
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack?.split("\n").slice(0, 4).join(" | ") : undefined,
    });
  }
  const response = errorResponse(error);
  if (rid) response.headers.set("x-request-id", rid);
  return response;
}

export function securityHeaders(extra: Record<string, string> = {}): HeadersInit {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Cache-Control": "no-store",
    ...extra,
  };
}
