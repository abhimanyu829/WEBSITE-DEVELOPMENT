import { getStore } from "@getlayers/db";
import { AppError, type JsonObject } from "@getlayers/shared";
import { authorizeCron } from "@/lib/cron-auth";
import { env } from "@/lib/env";
import { handleApiError, jsonOk } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function clerkGet<T>(path: string): Promise<T> {
  const response = await fetch(`https://api.clerk.com/v1${path}`, {
    headers: { Authorization: `Bearer ${env.clerkSecretKey}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new AppError("PROVIDER_ERROR", `Clerk API ${path} returned ${response.status}.`, 502);
  return (await response.json()) as T;
}

/**
 * Reconciliation job: pulls users, organizations and memberships from Clerk
 * and upserts them into the identity mirror tables. Repairs drift caused by
 * missed or failed Clerk webhooks. Runs every 5 minutes via the worker.
 */
export async function POST(request: Request) {
  const { requestId } = requestContext(request);
  try {
    authorizeCron(request);
    if (!env.clerkSecretKey) {
      if (!env.isDemoMode) throw new AppError("PROVIDER_NOT_CONFIGURED", "CLERK_SECRET_KEY is not configured.", 503);
      return jsonOk({ job: "reconcile-identity", skipped: true, reason: "Clerk is not configured in demo mode" });
    }
    const store = getStore();
    let repaired = 0;
    const users = await clerkGet<JsonObject[]>("/users?limit=100");
    for (const user of users) {
      const result = await store.applyClerkWebhookEvent("user.updated", user);
      if (result.handled) repaired += 1;
    }
    const organizations = await clerkGet<JsonObject[]>("/organizations?limit=100");
    for (const org of organizations) {
      const orgId = typeof org.id === "string" ? org.id : "";
      if (!orgId) continue;
      await store.applyClerkWebhookEvent("organization.updated", org);
      const memberships = await clerkGet<JsonObject[]>(`/organizations/${encodeURIComponent(orgId)}/memberships?limit=100`);
      for (const membership of memberships) {
        await store.applyClerkWebhookEvent("organizationMembership.created", membership);
        repaired += 1;
      }
    }
    await store.writeAudit({
      org_id: null,
      actor_user_id: null,
      action: "identity.reconciled",
      resource_type: "identity",
      resource_id: null,
      metadata: { users: users.length, organizations: organizations.length, upserts: repaired },
    });
    logEvent("info", "cron.reconcile_identity", { requestId, users: users.length, organizations: organizations.length, upserts: repaired });
    return jsonOk({ job: "reconcile-identity", users: users.length, organizations: organizations.length, upserts: repaired });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}

export async function GET(request: Request) {
  return POST(request);
}
