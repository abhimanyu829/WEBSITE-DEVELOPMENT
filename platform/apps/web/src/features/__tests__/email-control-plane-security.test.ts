import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@getlayers/shared";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const authState = vi.hoisted(() => ({ auth: null as AuthContext | null }));

vi.mock("@/lib/auth", async () => {
  const { AppError } = await import("@getlayers/shared");
  return {
    requirePlatformAdmin: async () => {
      if (!authState.auth || !authState.auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Not found.", 404);
      return authState.auth;
    },
    getAuthContext: async () => {
      if (!authState.auth) throw new AppError("UNAUTHENTICATED", "Sign in to continue.", 401);
      return authState.auth;
    },
    requireAuthContext: async () => {
      if (!authState.auth) throw new AppError("UNAUTHENTICATED", "Sign in to continue.", 401);
      return authState.auth;
    },
    requireStrictAuthContext: async () => {
      if (!authState.auth) throw new AppError("UNAUTHENTICATED", "Sign in to continue.", 401);
      return authState.auth;
    },
    requireAdminTotpSession: async () => {
      if (!authState.auth || !authState.auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Not found.", 404);
      return { id: "test-totp-session", enrollmentId: "test-enrollment", email: authState.auth.email };
    },
    requirePlatformAdminPage: async () => {
      if (!authState.auth || !authState.auth.isPlatformAdmin) throw new AppError("NOT_FOUND", "Not found.", 404);
      return authState.auth;
    },
    isClerkConfigured: () => false,
  };
});

let tempDir = "";
let db: typeof import("@getlayers/db");
let templatesRoute: typeof import("@/app/api/admin/email/templates/route");
let analyticsRoute: typeof import("@/app/api/admin/email/analytics/route");
let privacyRoute: typeof import("@/app/api/email/privacy/export/route");
let preferencesRoute: typeof import("@/app/api/email/preferences/route");

function authFor(userId: string, email: string, options: { isPlatformAdmin?: boolean; isElevatedAdmin?: boolean; permissions?: string[] } = {}): AuthContext {
  return {
    userId,
    orgId: `org-${userId}`,
    role: "owner",
    plan: "enterprise",
    email,
    displayName: "Security Tester",
    isPlatformAdmin: Boolean(options.isPlatformAdmin),
    isElevatedAdmin: Boolean(options.isElevatedAdmin),
    securityPermissions: options.permissions ?? [],
    isDemo: false,
  };
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "getlayers-email-security-"));
  process.env.LOCAL_DATA_FILE = join(tempDir, "store.json");
  process.env.ALLOW_DEMO_MODE = "true";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  db = await import("@getlayers/db");
  db.resetStoreCache();
  templatesRoute = await import("@/app/api/admin/email/templates/route");
  analyticsRoute = await import("@/app/api/admin/email/analytics/route");
  privacyRoute = await import("@/app/api/email/privacy/export/route");
  preferencesRoute = await import("@/app/api/email/preferences/route");
  const { ensureEmailSeed } = await import("@getlayers/email-core");
  await ensureEmailSeed();
});

afterAll(() => {
  db?.resetStoreCache();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 });
});

describe("Email control plane security", () => {
  it("returns 404 for unauthenticated/non-allowlisted admin requests and 403 for allowlisted admins missing email permissions", async () => {
    authState.auth = null;
    const unauth = await templatesRoute.GET();
    expect(unauth.status).toBe(404);
    authState.auth = authFor("user-non-admin", "user@example.test", { isPlatformAdmin: false });
    const nonAdmin = await analyticsRoute.GET(new Request("http://localhost/api/admin/email/analytics"));
    expect(nonAdmin.status).toBe(404);
    authState.auth = authFor("admin-limited", "admin@abhibhideveloper.tech", { isPlatformAdmin: true, isElevatedAdmin: false, permissions: [] });
    const forbiddenTemplates = await templatesRoute.GET();
    expect(forbiddenTemplates.status).toBe(403);
    const forbiddenAnalytics = await analyticsRoute.GET(new Request("http://localhost/api/admin/email/analytics"));
    expect(forbiddenAnalytics.status).toBe(403);
    authState.auth = authFor("admin-email", "admin@abhibhideveloper.tech", { isPlatformAdmin: true, isElevatedAdmin: false, permissions: ["email.analytics.view", "email.template.edit", "email.test.send"] });
    const okAnalytics = await analyticsRoute.GET(new Request("http://localhost/api/admin/email/analytics"));
    expect(okAnalytics.status).toBe(200);
    const okTemplates = await templatesRoute.GET();
    expect(okTemplates.status).toBe(200);
  });

  it("scopes user email privacy export to the authenticated user and isolates cross-tenant rows", async () => {
    const store = db.getStore();
    const userA = `email-sec-a-${randomUUID().slice(0, 8)}`;
    const userB = `email-sec-b-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    for (const [id, email] of [[userA, `${userA}@example.test`], [userB, `${userB}@example.test`]]) {
      await store.insertRow("profiles", { id, clerk_user_id: null, email, display_name: "Security User", avatar_url: null, is_platform_admin: false, created_at: now, updated_at: now });
    }
    const messageA = randomUUID();
    const messageB = randomUUID();
    const fixtures: Array<[string, string, string]> = [[messageA, userA, "auth.otp"], [messageB, userB, "billing.payment_succeeded"]];
    for (const [id, userId, templateKey] of fixtures) {
      await store.insertRow("email_messages", {
        id,
        outbox_id: null,
        org_id: `org-${userId}`,
        user_id: userId,
        recipient_email: `${userId}@example.test`,
        recipient_name: "Security User",
        template_key: templateKey,
        template_version: 1,
        subject: "Security test",
        category_key: templateKey.startsWith("auth") ? "auth" : "billing",
        provider_key: "mock_a",
        provider_message_id: `mock-${id}`,
        html_body_hash: "0".repeat(64),
        html_body_storage_key: null,
        plain_text_body: "test",
        status: "sent",
        sent_at: now,
        created_at: now,
        updated_at: now,
      });
    }
    authState.auth = authFor(userA, `${userA}@example.test`);
    const exportResponse = await privacyRoute.GET();
    expect(exportResponse.status).toBe(200);
    const exportText = JSON.stringify(await exportResponse.json());
    expect(exportText).toContain(messageA);
    expect(exportText).not.toContain(messageB);
    expect(exportText).not.toContain("billing.payment_succeeded");
    const prefUpdate = await preferencesRoute.PUT(new Request("http://localhost/api/email/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketing: true, lifecycle: false }) }));
    expect(prefUpdate.status).toBe(200);
    const prefsA = await store.getOne<Record<string, unknown>>("user_email_preferences", { user_id: userA });
    const prefsB = await store.getOne<Record<string, unknown>>("user_email_preferences", { user_id: userB });
    expect(prefsA?.marketing).toBe(true);
    expect(prefsA?.lifecycle).toBe(false);
    expect(prefsB).toBeNull();
    // Transactional/security cannot be disabled even if a caller tries.
    const disabledAttempt = await preferencesRoute.PUT(new Request("http://localhost/api/email/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ transactional: false, security: false }) }));
    expect(disabledAttempt.status).toBe(200);
    const prefsAfter = await store.getOne<Record<string, unknown>>("user_email_preferences", { user_id: userA });
    expect(prefsAfter?.transactional).toBe(true);
    expect(prefsAfter?.security).toBe(true);
  });

  it("10 RLS migrations enable and force row level security with tenant/admin policies for all email tables", () => {
    const sql = [
      "packages/db/supabase/migrations/4730_email_providers_domains.sql",
      "packages/db/supabase/migrations/4731_email_categories_templates.sql",
      "packages/db/supabase/migrations/4732_email_outbox_messages_events.sql",
      "packages/db/supabase/migrations/4733_email_preferences_suppressions.sql",
      "packages/db/supabase/migrations/4734_email_automation.sql",
      "packages/db/supabase/migrations/4735_email_analytics.sql",
      "packages/db/supabase/migrations/4736_email_rls_and_grants.sql",
    ].map((file) => readFileSync(join(process.cwd(), "..", "..", file), "utf8")).join("\n");
    const tables = ["email_providers", "email_provider_health_events", "email_sender_domains", "email_categories", "email_templates", "email_template_versions", "email_outbox", "email_messages", "email_events", "user_email_preferences", "email_suppressions", "email_automation_rules", "email_automation_runs", "email_analytics_daily"];
    for (const table of tables) {
      expect(sql).toMatch(new RegExp(`alter table public\\.${table} enable row level security`, "i"));
      expect(sql).toMatch(new RegExp(`alter table public\\.${table} force row level security`, "i"));
    }
    expect(sql).toContain("org_id = public.current_org_id()");
    expect(sql).toContain("public.is_platform_admin()");
    expect(sql).toContain("user_id = public.current_profile_id()");
    expect(sql).toContain("grant select, insert, update, delete on table");
  });
});
