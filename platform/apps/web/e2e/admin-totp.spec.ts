import { expect, test } from "@playwright/test";

test.describe("Admin TOTP Gate E2E", () => {
  test("hides TOTP API endpoints from unauthenticated callers with 404", async ({ request }) => {
    const endpoints: Array<{ method: "GET" | "POST"; path: string; data?: Record<string, unknown> }> = [
      { method: "GET", path: "/api/admin/totp/status" },
      { method: "POST", path: "/api/admin/totp/setup/start" },
      { method: "POST", path: "/api/admin/totp/setup/complete", data: {} },
      { method: "POST", path: "/api/admin/totp/setup/cancel", data: { enrollmentId: "none" } },
      { method: "POST", path: "/api/admin/totp/verify", data: { code: "000000", deviceFingerprint: "a".repeat(64) } },
      { method: "POST", path: "/api/admin/totp/verify-recovery", data: { recoveryCode: "AAAA-BBBB", newDeviceFingerprint: "b".repeat(64) } },
      { method: "POST", path: "/api/admin/totp/session/refresh", data: {} },
      { method: "POST", path: "/api/admin/totp/session/revoke" },
    ];
    for (const ep of endpoints) {
      const res = ep.method === "GET" ? await request.get(ep.path) : await request.post(ep.path, { data: ep.data });
      expect([401, 404], `${ep.method} ${ep.path}`).toContain(res.status());
      const body = await res.text();
      expect(body).not.toContain("luckypal5002@gmail.com");
      expect(body).not.toContain("support@abhibhideveloper.tech");
      expect(body).not.toContain("ADMIN_TOTP_ENCRYPTION_KEY");
    }
  });

  test("does not leak TOTP UI existence on /admin/verify-totp, totp-setup, or recovery when unauthenticated", async ({ page }) => {
    for (const route of ["/admin/verify-totp", "/admin/security/totp-setup", "/admin/security/recovery"]) {
      const res = await page.goto(route);
      expect(res, route).not.toBeNull();
      const status = res!.status();
      expect([404, 200, 307, 308], route).toContain(status);
      const text = await page.textContent("body");
      expect(text ?? "").not.toContain("luckypal5002@gmail.com");
      expect(text ?? "").not.toContain("support@abhibhideveloper.tech");
    }
  });

  test("live Clerk admin session redirects /admin -> /admin/verify-totp when TOTP cookie absent", async ({ page, context }) => {
    const clerkCookie = process.env.E2E_ADMIN_CLERK_COOKIE;
    test.skip(!clerkCookie, "Requires E2E_ADMIN_CLERK_COOKIE for live Clerk session verification.");
    await context.addCookies([
      {
        name: "__session",
        value: clerkCookie!,
        domain: new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").hostname,
        path: "/",
      },
    ]);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin\/(verify-totp|security\/totp-setup)/);
  });
});

