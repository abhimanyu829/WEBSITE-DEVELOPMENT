/**
 * Public, build-time-inlined environment for browser instrumentation.
 * Next.js only inlines statically referenced NEXT_PUBLIC_* variables in client
 * bundles, so these three references must stay literal. Never add secrets here.
 */
export const clientEnv = {
  appUrl: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
  clerkPublishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || "",
  sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN || "",
  sentryEnvironment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || "development",
} as const;
