import { describe, expect, it } from "vitest";
import { PLAN_CATALOG } from "@getlayers/shared";
import {
  getDefaultPlanOptionAmount,
  getLivePlan,
  getLivePlanCatalog,
  savePlanCatalogConfig,
} from "@/features/plans/catalog";

describe("live plan catalog", () => {
  it("keeps default PLAN_CATALOG prices until admin saves a managed override", async () => {
    const catalog = await getLivePlanCatalog();
    const free = catalog.find((item) => item.id === "free");
    const pro = catalog.find((item) => item.id === "pro");
    const enterprise = catalog.find((item) => item.id === "enterprise");

    expect(free?.amountInr).toBe(0);
    expect(pro?.amountInr).toBe(PLAN_CATALOG.pro.amountInr);
    expect(enterprise?.amountInr).toBe(PLAN_CATALOG.enterprise.amountInr);
    expect(getDefaultPlanOptionAmount("pro", "monthly")).toBe(2499);
    expect(getDefaultPlanOptionAmount("enterprise", "lifetime")).toBe(89990);
  });

  it("rejects invalid audit reason, empty features, or zero paid price", async () => {
    await expect(
      savePlanCatalogConfig({
        actorUserId: "admin-test",
        planId: "pro",
        name: "Pro",
        eyebrow: "Creators",
        description: "Test",
        cadenceLabel: "per month",
        highlight: true,
        amountInr: 2000,
        billingOptions: [{ id: "monthly", label: "Monthly", amountInr: 2000, interval: "month", note: "Monthly" }],
        features: ["20 active projects"],
        limits: { project_limit: 20, ai_edits: 1000, deployments: 20, mcp_access: 1, premium_models: 1, custom_domains: 3 },
        reason: "no",
      }),
    ).rejects.toThrow(/4 characters/i);

    await expect(
      savePlanCatalogConfig({
        actorUserId: "admin-test",
        planId: "pro",
        name: "Pro",
        eyebrow: "Creators",
        description: "Test",
        cadenceLabel: "per month",
        highlight: true,
        amountInr: 2000,
        billingOptions: [{ id: "monthly", label: "Monthly", amountInr: 2000, interval: "month", note: "Monthly" }],
        features: ["   "],
        limits: { project_limit: 20, ai_edits: 1000, deployments: 20, mcp_access: 1, premium_models: 1, custom_domains: 3 },
        reason: "Valid reason",
      }),
    ).rejects.toThrow(/feature bullet/i);

    await expect(
      savePlanCatalogConfig({
        actorUserId: "admin-test",
        planId: "pro",
        name: "Pro",
        eyebrow: "Creators",
        description: "Test",
        cadenceLabel: "per month",
        highlight: true,
        amountInr: 0,
        billingOptions: [{ id: "monthly", label: "Monthly", amountInr: 0, interval: "month", note: "Monthly" }],
        features: ["20 active projects"],
        limits: { project_limit: 20, ai_edits: 1000, deployments: 20, mcp_access: 1, premium_models: 1, custom_domains: 3 },
        reason: "Valid reason",
      }),
    ).rejects.toThrow(/greater than 0/i);
  });

  it("persists admin-updated price, billing options, feature bullets, and limits", async () => {
    const saved = await savePlanCatalogConfig({
      actorUserId: "admin-test",
      planId: "pro",
      name: "Pro",
      eyebrow: "For freelancers",
      description: "Updated Pro description",
      cadenceLabel: "per month",
      highlight: true,
      amountInr: 2000,
      billingOptions: [
        { id: "monthly", label: "Monthly", amountInr: 2000, interval: "month", note: "Billed monthly" },
        { id: "yearly", label: "Yearly", amountInr: 20000, interval: "year", note: "Billed yearly" },
      ],
      features: [
        "25 active projects",
        "1,500 AI edits per month",
        "20 deployments per month",
        "All admin-approved premium models",
        "MCP server access for Claude, Cursor & Codex",
        "3 custom domains",
        "Priority email support",
      ],
      limits: {
        project_limit: 25,
        ai_edits: 1500,
        deployments: 20,
        mcp_access: 1,
        premium_models: 1,
        custom_domains: 3,
      },
      reason: "Test admin price update to 2000 INR",
    });

    expect(saved.managed).toBe(true);
    expect(saved.amountInr).toBe(2000);
    expect(saved.billingOptions[0]?.amountInr).toBe(2000);
    expect(saved.billingOptions[1]?.amountInr).toBe(20000);

    const live = await getLivePlan("pro");
    expect(live.amountInr).toBe(2000);
    expect(live.amountLabel).toBe("₹2,000");
    expect(live.features).toContain("25 active projects");
    expect(live.features).toContain("Priority email support");
    expect(live.limits.project_limit).toBe(25);
    expect(live.limits.ai_edits).toBe(1500);
  });
});

