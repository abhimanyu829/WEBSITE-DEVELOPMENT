import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@getlayers/shared",
    "@getlayers/config",
    "@getlayers/observability",
    "@getlayers/db",
    "@getlayers/ai",
    "@getlayers/sandbox",
    "@getlayers/deploy",
    "@getlayers/ui",
    "@getlayers/context-security",
    "@getlayers/skills",
    "@getlayers/agent-runtime",
    "@getlayers/agent-graph",
    "@getlayers/agent-registry",
    "@getlayers/skills-registry",
    "@getlayers/prompt-library",
    "@getlayers/connector-gateway",
    "@getlayers/agent-terminal",
    "@getlayers/tool-gateway",
    "@getlayers/preview-stream",
    "@getlayers/threat-detection",
    "@getlayers/emergency-control",
    "@getlayers/sandbox-adapters",
    "@getlayers/deployment-targets",
    "@getlayers/load-balancer",
    "@getlayers/subdomains",
    "@getlayers/cloudflare-tunnels",
    "@getlayers/custom-model-providers",
    "@getlayers/admin-access",
    "@getlayers/admin-totp",
    "@getlayers/email-core",
    "@getlayers/email-templates",
    "@getlayers/email-automation",
    "@getlayers/email-analytics",
  ],
  experimental: { authInterrupts: true },
  serverExternalPackages: ["razorpay"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/fonts/:path*",
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
          {
            key: "Content-Security-Policy",
            value: (() => {
              const isProd = process.env.NODE_ENV === "production";
              const clerkCustom = " https://clerk.abhibhideveloper.tech https://accounts.abhibhideveloper.tech";
              const clerkCaptcha = " https://challenges.cloudflare.com";
              const cfBeaconScript = " https://static.cloudflareinsights.com";
              const cfBeaconConnect = " https://cloudflareinsights.com";
              const clerkDev = isProd ? "" : " https://*.clerk.accounts.dev";
              const unsafeEval = isProd ? "" : " 'unsafe-eval'";
              return `default-src 'self'; script-src 'self' 'unsafe-inline'${unsafeEval}${clerkCustom}${clerkCaptcha}${cfBeaconScript}${clerkDev} https://*.clerk.com https://checkout.razorpay.com; connect-src 'self'${clerkCustom}${clerkCaptcha}${cfBeaconConnect}${clerkDev} https://*.clerk.com https://api.clerk.com https://*.ingest.de.sentry.io https://api.razorpay.com https://lumberjack.razorpay.com https://*.supabase.co wss://*.supabase.co; frame-src 'self'${clerkCustom}${clerkCaptcha}${clerkDev} https://*.clerk.com https://checkout.razorpay.com https://api.razorpay.com; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self' blob:; worker-src 'self' blob:; form-action 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`;
            })(),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
