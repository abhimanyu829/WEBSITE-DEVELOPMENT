import * as Sentry from "@sentry/nextjs";
import { readEnv } from "@getlayers/shared/env";

/**
 * Next.js 16 server/edge instrumentation hook. Sentry is initialised only when
 * SENTRY_DSN is present; onRequestError captures Server Component, route
 * handler and proxy errors with the release tag and redacted PII.
 */
export async function register(): Promise<void> {
  if (!readEnv("SENTRY_DSN")) return;
  const runtime = readEnv("NEXT_RUNTIME");
  if (runtime === "nodejs") {
    await import("./sentry.server.config");
  } else if (runtime === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
