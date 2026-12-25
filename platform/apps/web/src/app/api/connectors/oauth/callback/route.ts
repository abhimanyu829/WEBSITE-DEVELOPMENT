import { NextResponse } from "next/server";
import { requireAuthContext } from "@/lib/auth";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { completeConnectorOAuth } from "@/features/connectors/connectors";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const providerError = url.searchParams.get("error");
  const failure = (message: string) => {
    const target = new URL("/dashboard/integrations", env.appUrl);
    target.searchParams.set("oauth", "error");
    target.searchParams.set("message", message);
    return NextResponse.redirect(target, 302);
  };
  try {
    const auth = await requireAuthContext();
    if (providerError) return failure("Provider rejected the authorization request.");
    if (!code || !state) return failure("Missing OAuth code or state.");
    const redirectUri = `${env.appUrl}/api/connectors/oauth/callback`;
    const result = await completeConnectorOAuth({ state, code, redirectUri, expectedOrgId: auth.orgId, expectedUserId: auth.userId });
    const target = new URL("/dashboard/integrations", env.appUrl);
    target.searchParams.set("oauth", "connected");
    target.searchParams.set("provider", result.providerKey);
    return NextResponse.redirect(target, 302);
  } catch (error) {
    logEvent("warn", "connectors.oauth_callback_failed", { error: error instanceof Error ? error.message : String(error) });
    return failure("OAuth connection failed. Please try again.");
  }
}
