import { expect, test } from "@playwright/test";

test.describe("Phase 1 smoke", () => {
  test("liveness, readiness and correlation id", async ({ request }) => {
    const health = await request.get("/health", { headers: { "x-request-id": "e2e-health-001" } });
    expect(health.status()).toBe(200);
    expect(health.headers()["x-request-id"]).toBe("e2e-health-001");
    const body = await health.json();
    expect(body.status).toBe("ok");
    expect(typeof body.version).toBe("string");
    expect(body.checks.database).toBeTruthy();

    const live = await request.get("/health/live");
    expect(live.status()).toBe(200);
    expect((await live.json()).checks.process).toBe("ok");

    const ready = await request.get("/health/ready");
    expect(ready.status()).toBe(200);
    const readyBody = await ready.json();
    expect(readyBody.status).toBe("ok");
    expect(["ok", "demo_local"]).toContain(readyBody.checks.database);
  });

  test("public landing page renders in the approved dark cinematic UI", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/ABHIBHIDEVELOPER Studio/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Cinematic AI sites");
    await expect(page.getByRole("link", { name: /All Templates/i }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /Open Studio/i }).first()).toBeVisible();
  });

  test("template library and pricing page render", async ({ page }) => {
    await page.goto("/templates");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Pick a starting point");
    await expect(page.getByRole("button", { name: /Open Kova in Studio/i }).first()).toBeVisible();

    await page.goto("/pricing");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Every layer, in one place");
    await expect(page.getByRole("heading", { name: "Pro", exact: true })).toBeVisible();
  });

  test("sign-in route renders (Clerk UI when configured, demo entry otherwise)", async ({ page }) => {
    await page.goto("/sign-in");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/You are already inside|Sign in/i);
    await expect(page).toHaveTitle(/Sign in/i);
  });

  test("admin entry renders for the platform admin", async ({ page }) => {
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Platform overview");
    await expect(page.getByRole("heading", { name: /Runtime & configuration/i })).toBeVisible();
  });

  test("Phase 2–13 surfaces render (status, support, team, analytics, sandboxes, providers, admin support)", async ({ page }) => {
    await page.goto("/status");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("All systems operational");

    await page.goto("/dashboard/support");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("How can we help");
    await expect(page.getByRole("heading", { name: /Open a support ticket/i })).toBeVisible();

    await page.goto("/dashboard/team");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Team");

    await page.goto("/admin/analytics");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Analytics & feedback");
    await expect(page.getByRole("heading", { name: /Model cost & quality comparison/i })).toBeVisible();

    await page.goto("/admin/sandboxes");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Sandboxes");

    await page.goto("/admin/providers");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Providers & health");

    await page.goto("/admin/support");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Support tickets");
  });

  test("support ticket API and unsigned Clerk webhook fail-closed behaviour", async ({ request }) => {
    const created = await request.post("/api/support/tickets", { data: { subject: "E2E smoke ticket", body: "Created by the Phase 13 Playwright smoke test.", priority: "normal" } });
    expect(created.status()).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.data.ticket.status).toBe("open");
    const listed = await request.get("/api/support/tickets");
    expect(listed.status()).toBe(200);
    expect((await listed.json()).data.tickets.some((t: { subject: string }) => t.subject === "E2E smoke ticket")).toBe(true);

    const webhook = await request.post("/api/webhooks/clerk", { data: { type: "user.created", data: {} }, headers: { "svix-id": "msg_e2e", "svix-timestamp": "1", "svix-signature": "v1,invalid" } });
    expect([400, 503]).toContain(webhook.status());
  });
});
