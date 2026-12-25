import { describe, expect, it } from "vitest";
import {
  HITL_TOOLS,
  defaultToolRisk,
  derivePlanFromPrompt,
  graphThreadKey,
  normalizePlanMatrixKey,
  sanitizeGraphOutput,
  toolRequiresHitl,
} from "../index";

describe("Phase 39 agent graph purity", () => {
  it("sanitizes outputs so users never receive secrets, code fences or raw terminal output", () => {
    const secret = sanitizeGraphOutput("Stripe key is sk_live_1234567890abcdef and token=abcdefghijklmnop");
    expect(secret).not.toContain("sk_live_1234567890abcdef");
    expect(secret).not.toContain("abcdefghijklmnop");
    const code = sanitizeGraphOutput("```ts\nexport const secret = process.env.SECRET;\n```");
    expect(code).not.toContain("process.env.SECRET");
    expect(code).not.toContain("```");
    expect(code.length).toBeLessThanOrEqual(1200);
  });

  it("identifies HITL tools and risk ceilings", () => {
    expect(HITL_TOOLS.has("terminal.run")).toBe(true);
    expect(HITL_TOOLS.has("connector.call")).toBe(true);
    expect(toolRequiresHitl("files.read", 5, false)).toBe(false);
    expect(toolRequiresHitl("connector.call", 35, false)).toBe(true);
    expect(toolRequiresHitl("files.write", 70, false)).toBe(true);
    expect(toolRequiresHitl("files.write", 20, true)).toBe(true);
    expect(defaultToolRisk("files.read")).toBeLessThan(defaultToolRisk("terminal.run"));
  });

  it("builds tenant-safe thread keys and maps the Plus alias to business", () => {
    expect(graphThreadKey("sess-1", "task-1")).toBe("sess-1:task-1");
    expect(normalizePlanMatrixKey("plus")).toBe("business");
    expect(normalizePlanMatrixKey("Plus")).toBe("business");
    expect(normalizePlanMatrixKey("PRO")).toBe("pro");
  });

  it("derives plans that route work to specialist sub-agents only", () => {
    const ui = derivePlanFromPrompt({ prompt: "Redesign the landing hero UI theme" });
    expect(ui.length).toBeGreaterThan(0);
    expect(ui.every((step) => step.agentKey !== "supervisor")).toBe(true);
    const db = derivePlanFromPrompt({ prompt: "Create a database migration for the orders table" });
    expect(db.some((step) => step.toolCall.tool === "database.migration.create" && step.agentKey === "database")).toBe(true);
    const stripe = derivePlanFromPrompt({ prompt: "Connect Stripe billing and list customers" });
    expect(stripe.some((step) => step.toolCall.tool === "connector.call" && step.toolCall.requiresApproval === true)).toBe(true);
  });
});
