import { describe, expect, it } from "vitest";
import { conditionEvaluator, evaluateCondition, simulateAutomationRule, stepExecutor } from "../index";

describe("email automation primitives", () => {
  it("evaluates flat, nested and structured conditions", () => {
    expect(conditionEvaluator({ plan: "pro" }, { plan: "pro" })).toBe(true);
    expect(evaluateCondition({ and: [{ plan: "pro" }, { field: "credits", op: "gte", value: 100 }] }, { plan: "pro", credits: 150 })).toBe(true);
    expect(evaluateCondition({ or: [{ plan: "free" }, { not: { plan: "free" } }] }, { plan: "pro" })).toBe(true);
    expect(evaluateCondition({ field: "flags.beta", op: "exists" }, { flags: { beta: true } })).toBe(true);
    expect(evaluateCondition({ plan: "free" }, { plan: "pro" })).toBe(false);
  });

  it("executes SEND_TEMPLATE, WAIT, IF/ELSE and STOP semantics in dry-run simulation", () => {
    const result = stepExecutor({
      actions: [
        { type: "IF", condition: { plan: "pro" }, then: [{ type: "SEND_TEMPLATE", templateKey: "survey.nps" }], else: [{ type: "STOP" }] },
        { type: "WAIT", days: 1 },
        { type: "STOP" },
        { type: "SEND_TEMPLATE", templateKey: "marketing.promotion" },
      ],
    }, { plan: "pro" });
    expect(result.matchedActions.map((action) => action.templateKey)).toEqual(["survey.nps"]);
    expect(result.waits).toBe(1);
    expect(result.stopped).toBe(true);
    const free = simulateAutomationRule({ actions: [{ type: "IF", condition: { plan: "pro" }, then: [{ type: "SEND_TEMPLATE", templateKey: "survey.nps" }], else: [{ type: "STOP" }] }] }, { plan: "free" });
    expect(free.matchedActions).toEqual([]);
    expect(free.stopped).toBe(true);
  });
});
