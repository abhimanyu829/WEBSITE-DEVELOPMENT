import { describe, expect, it } from "vitest";
import { PLATFORM_GUARDRAILS, PROMPT_TYPES, hashPromptTemplate, scanPromptForSecrets } from "../index";

describe("Phase 37 prompt library purity", () => {
  it("declares the five prompt types and platform-owned guardrails", () => {
    expect(PROMPT_TYPES).toEqual(["system", "task", "agent", "skill", "guardrail"]);
    expect(PLATFORM_GUARDRAILS.length).toBeGreaterThanOrEqual(3);
    for (const guardrail of PLATFORM_GUARDRAILS) {
      expect(guardrail.key.startsWith("guardrail.")).toBe(true);
      expect(guardrail.template.length).toBeGreaterThan(20);
    }
  });

  it("detects secret-like content at publish time and hashes templates deterministically", () => {
    expect(scanPromptForSecrets("Use {{projectName}} as the project name.").clean).toBe(true);
    expect(scanPromptForSecrets("Ship with key sk_live_1234567890abcdef and token=abcdefghijklmnop").clean).toBe(false);
    expect(scanPromptForSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz").clean).toBe(false);
    expect(hashPromptTemplate("Hello {{name}}", ["name"])).toBe(hashPromptTemplate("Hello {{name}}", ["name"]));
    expect(hashPromptTemplate("Hello {{name}}", ["name"])).not.toBe(hashPromptTemplate("Hello {{name}}!", ["name"]));
  });
});
