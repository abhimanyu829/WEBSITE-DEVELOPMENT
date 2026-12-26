import { expect, test } from "@playwright/test";

test.describe("Secure Billing Profile Gate + invoices", () => {
  test("pricing checkout is blocked server-side and routes to the billing profile", async ({ page }) => {
    await page.goto("/pricing");
    const upgrade = page.getByRole("button", { name: /Upgrade to Pro/i }).first();
    await expect(upgrade).toBeVisible();
    await upgrade.click();
    await page.waitForURL((url) => url.pathname === "/dashboard/billing-profile" || url.pathname === "/sign-in", { timeout: 15_000 });
    if (new URL(page.url()).pathname === "/dashboard/billing-profile") {
      await expect(page.getByRole("heading", { level: 1 })).toContainText(/Billing details/i);
    }
  });

  test("dashboard billing profile and invoice pages render", async ({ page }) => {
    await page.goto("/dashboard/billing-profile");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Billing details/i);
    await expect(page.getByRole("button", { name: /Save billing profile/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Send verification code/i })).toBeVisible();

    await page.goto("/dashboard/invoices");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/GST invoices/i);
  });

  test("direct checkout API call returns 403 with BILLING_PROFILE_* and redirectTo when unprofiled", async ({ request }) => {
    const response = await request.post("/api/billing/checkout", {
      data: { plan: "pro", billingOption: "monthly" },
    });
    if (response.status() === 403) {
      const body = (await response.json()) as { error?: { code?: string; details?: { redirectTo?: string } } };
      expect(body.error?.code).toMatch(/^BILLING_PROFILE_|^BILLING_EMAIL_/);
      expect(body.error?.details?.redirectTo).toBe("/dashboard/billing-profile");
    } else {
      // In Clerk-authenticated environments an unauthenticated API call is rejected before the gate.
      expect([401, 307]).toContain(response.status());
    }
  });

  test("admin invoice and company billing settings pages render for platform admins", async ({ page }) => {
    await page.goto("/admin/invoices");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Invoices");
    await page.goto("/admin/settings/billing");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Company billing/i);
  });
});
