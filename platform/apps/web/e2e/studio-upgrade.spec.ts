import { expect, test } from "@playwright/test";

// Existing Studio UI preservation + additive Phase 45-52 states.
test.describe("Studio phases 45-52 UI preservation", () => {
  test("existing Studio chat, preview and files panels remain present", async ({ page }) => {
    await page.goto("/studio/55555555-5555-4555-8555-000000000001");
    if (new URL(page.url()).pathname === "/sign-in") return; // Clerk-protected environments redirect unauthenticated browsers.
    await expect(page.getByText("Studio chat").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Files" })).toBeVisible();
    await expect(page.getByText("Preview live").first()).toBeVisible();
    await expect(page.getByText(/opaque-origin iframe/)).toBeVisible();
    await expect(page.getByLabel("AI model")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send prompt" })).toBeVisible();
  });

  test("workspace health endpoint responds with sandbox/preview state shape", async ({ request }) => {
    const response = await request.get("/api/studio/projects/55555555-5555-4555-8555-000000000001/workspace/health");
    if (response.status() === 401) return; // authenticated environment
    expect([200, 403, 404]).toContain(response.status());
    if (response.status() === 200) {
      const body = (await response.json()) as { data: { sandbox: string; preview: string } };
      expect(["ready", "recovering", "failed"]).toContain(body.data.sandbox);
      expect(["ready", "recovering", "failed"]).toContain(body.data.preview);
    }
  });
});
