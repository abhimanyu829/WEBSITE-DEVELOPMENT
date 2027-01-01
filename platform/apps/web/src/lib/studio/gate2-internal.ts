import type { ZodSchema } from "zod";
import { AppError } from "@getlayers/shared";
import { handleApiError, jsonOk, readBodyText, securityHeaders } from "@/lib/http";
import { GATE2_MAX_SYNC_FILES, verifyGate2S2SHeaders } from "./gate2-handoff";

const MAX_INTERNAL_BODY_BYTES = 2_000_000;

function applySecurityHeaders(response: Response): Response {
  const headers = securityHeaders();
  for (const [key, value] of Object.entries(headers)) response.headers.set(key, String(value));
  return response;
}

/**
 * Shared boundary for every `/api/internal/gate2/*` route. Self-authenticates
 * via protocol version + timestamp + HMAC over the exact raw body before any
 * JSON parsing or business logic. Failures return structured Gate 2 errors.
 */
export async function handleGate2Internal<T>(
  request: Request,
  schema: ZodSchema<T>,
  handler: (input: T) => Promise<unknown>,
): Promise<Response> {
  try {
    const rawBody = await readBodyText(request, MAX_INTERNAL_BODY_BYTES);
    verifyGate2S2SHeaders(request, rawBody);
    let parsedJson: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        throw new AppError("VALIDATION_ERROR", "Request body must be valid JSON.", 400);
      }
    }
    const parsed = schema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new AppError(
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "Request validation failed.",
        400,
        parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join("."), message: issue.message })),
      );
    }
    const result = await handler(parsed.data);
    return applySecurityHeaders(jsonOk(result));
  } catch (error) {
    return applySecurityHeaders(handleApiError(error));
  }
}

export const GATE2_INTERNAL_MAX_SYNC_FILES = GATE2_MAX_SYNC_FILES;
