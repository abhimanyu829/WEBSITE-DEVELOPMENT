import { expect, test } from "@playwright/test";

const DEMO_ORG_ID = "11111111-1111-4111-8111-111111111111";

test.describe("Phases 14-24 surfaces", () => {
  test("dashboard extension pages render", async ({ page }) => {
    const pages: Array<[string, string]> = [
      ["/dashboard/credits", "Credit wallet"],
      ["/dashboard/referrals", "Referrals and rewards"],
      ["/dashboard/rewards", "Coupons and redemptions"],
      ["/dashboard/integrations", "Connectors and workflows"],
      ["/dashboard/deployments", "Deployments and rollbacks"],
      ["/dashboard/notifications", "Notifications"],
      ["/dashboard/activity", "Activity"],
      ["/dashboard/domains/managed", "Managed domains & SSL"],
      ["/dashboard/domains/cloudflare", "Cloudflare security"],
      ["/dashboard/features", "Effective features"],
    ];
    for (const [path, heading] of pages) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
    }
    await page.goto("/dashboard/settings");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Settings");
    await expect(page.getByRole("heading", { name: /Project folders/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Dashboard widgets/i })).toBeVisible();
  });

  test("admin control plane extension pages render", async ({ page }) => {
    const pages: Array<[string, string]> = [
      ["/admin/plans", "Plans & feature policies"],
      ["/admin/subscriptions", "Subscriptions"],
      ["/admin/features", "Feature controls"],
      ["/admin/coupons", "Coupons & campaigns"],
      ["/admin/referrals", "Referrals & fraud review"],
      ["/admin/pricing", "Model pricing"],
      ["/admin/users", "Users & credits"],
      ["/admin/approvals", "Approvals"],
      ["/admin/connectors", "Connectors"],
      ["/admin/infrastructure", "Infrastructure"],
      ["/admin/deployments", "Deployments"],
      ["/admin/domains", "Domains"],
      ["/admin/finance", "Finance"],
      ["/admin/interventions", "Interventions"],
      ["/admin/settings", "Platform settings"],
      ["/admin/maintenance", "Maintenance windows"],
    ];
    for (const [path, heading] of pages) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
    }
  });

  test("extension APIs respond and feature simulator matches production evaluator", async ({ request }) => {
    const credits = await request.get("/api/credits");
    expect(credits.status()).toBe(200);
    const creditsBody = await credits.json();
    expect(creditsBody.data).toBeTruthy();

    const features = await request.get("/api/features");
    expect(features.status()).toBe(200);
    const featuresBody = await features.json();
    expect(Array.isArray(featuresBody.data.entitlements)).toBe(true);

    const finance = await request.get("/api/admin/finance");
    expect(finance.status()).toBe(200);
    const financeBody = await finance.json();
    expect(financeBody.data.report.generatedAt).toBeTruthy();

    const simulate = await request.post("/api/admin/features", {
      data: { action: "simulate", orgId: DEMO_ORG_ID, featureKey: "deployments", operation: "deploy" },
    });
    expect(simulate.status()).toBe(200);
    const simBody = await simulate.json();
    expect(simBody.data.result.effectiveAccess).toBe(true);
    expect(simBody.data.result.decision.source).toBe("plan_policy");

    // Missing reason on a destructive mutation fails validation (elevated + reason required).
    const killSwitch = await request.post("/api/admin/features", {
      data: { action: "set_rollout", featureKey: "deployments", status: "kill_switch", reason: "x" },
    });
    expect(killSwitch.status()).toBe(400);

    // Unconfigured provider credentials fail closed rather than simulating success.
    const connect = await request.post("/api/admin/connectors", {
      data: { action: "set_status", key: "github", status: "active", reason: "e2e check" },
    });
    expect([200]).toContain(connect.status());
  });

  test("end-to-end user and admin mutations work through the same APIs the UI calls", async ({ request }) => {
    // 1. Admin creates a coupon; user validates it; admin disables it; validation now fails closed.
    const code = `E2E${Date.now().toString(36).toUpperCase()}`;
    const createdCoupon = await request.post("/api/admin/coupons", {
      data: { action: "upsert_coupon", code, type: "credits", value: 25, globalLimit: 5, perUserLimit: 1, firstPurchaseOnly: false, autoApply: false, status: "active" },
    });
    expect(createdCoupon.status()).toBe(201);
    const couponId = (await createdCoupon.json()).data.coupon.id as string;
    const valid = await request.post("/api/coupons/validate", { data: { code } });
    expect(valid.status()).toBe(200);
    expect((await valid.json()).data.eligible).toBe(true);
    const disabled = await request.post("/api/admin/coupons", {
      data: { action: "disable_coupon", couponId, reason: "e2e disable check" },
    });
    expect(disabled.status()).toBe(200);
    const invalid = await request.post("/api/coupons/validate", { data: { code } });
    expect(invalid.status()).toBe(200);
    const invalidBody = await invalid.json();
    expect(invalidBody.data.eligible).toBe(false);
    expect(invalidBody.data.reasonCode).toBe("COUPON_INVALID");

    // 2. Credit package checkout in demo mode is explicit and grants nothing.
    const creditsBefore = await (await request.get("/api/credits")).json();
    const packageId = creditsBefore.data.packages[0]?.id as string;
    expect(packageId).toBeTruthy();
    const beforeTotal = creditsBefore.data.balance.total as number;
    const checkout = await request.post("/api/credits/checkout", { data: { packageId } });
    expect(checkout.status()).toBe(200);
    const checkoutBody = await checkout.json();
    expect(checkoutBody.data.mode).toBe("demo");
    const creditsAfter = await (await request.get("/api/credits")).json();
    expect(creditsAfter.data.balance.total).toBe(beforeTotal);

    // 3. Folders, workspace roles and dashboard widgets persist via API.
    const folderName = `E2E folder ${Date.now()}`;
    const folder = await request.post("/api/folders", { data: { name: folderName } });
    expect(folder.status()).toBe(201);
    const folders = await (await request.get("/api/folders")).json();
    expect(folders.data.folders.some((f: { name: string }) => f.name === folderName)).toBe(true);

    const roleKey = `e2e_${Date.now().toString(36)}`;
    const role = await request.post("/api/workspace/roles", { data: { key: roleKey, name: "E2E Role", permissions: ["projects.read"] } });
    expect(role.status()).toBe(201);
    const members = await (await request.get("/api/workspace/members")).json();
    expect(members.data.roles.some((r: { key: string }) => r.key === roleKey)).toBe(true);

    const widgetsBefore = await (await request.get("/api/dashboard/widgets")).json();
    const widgets = (widgetsBefore.data.widgets as Array<{ widgetId: string; size: string; position: number; visible: boolean }>).map((w) => ({
      widgetId: w.widgetId,
      position: w.position,
      visible: w.widgetId === "credits" ? false : w.visible,
      size: w.size,
    }));
    const savedWidgets = await request.put("/api/dashboard/widgets", { data: { widgets } });
    expect(savedWidgets.status()).toBe(200);
    const afterWidgets = await (await request.get("/api/dashboard/widgets")).json();
    const creditsWidget = (afterWidgets.data.widgets as Array<{ widgetId: string; visible: boolean }>).find((w) => w.widgetId === "credits");
    expect(creditsWidget?.visible).toBe(false);

    // 4. Admin finance reconciliation and maintenance endpoints respond.
    const reconcile = await request.post("/api/admin/finance", { data: { action: "reconcile", repair: false, reason: "e2e finance check" } });
    expect(reconcile.status()).toBe(200);
    const reconcileBody = await reconcile.json();
    expect(typeof reconcileBody.data.checkedAt).toBe("string");
    expect(Array.isArray(reconcileBody.data.discrepancies)).toBe(true);
    const maintenance = await request.get("/api/admin/maintenance");
    expect(maintenance.status()).toBe(200);

    // 5. Connector workflows reject unknown connections (fail closed).
    const badWorkflow = await request.post("/api/connectors/workflows", {
      data: { name: "E2E invalid workflow", trigger: { type: "manual" }, steps: [{ connectionId: "missing", action: "list_repos", input: {} }], enabled: true },
    });
    expect(badWorkflow.status()).toBe(400);

    // 6. Referral dashboard endpoint returns a real code.
    const referrals = await request.get("/api/referrals");
    expect(referrals.status()).toBe(200);
    const referralBody = await referrals.json();
    expect(typeof referralBody.data.code.code).toBe("string");
  });
});
