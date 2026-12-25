import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import {
  approvalLevelForTaskType,
  assertAgentTransition,
  assertNoRawSourceToClient,
  assertSessionTransition,
  canTransitionAgent,
  canTransitionSession,
  classifyTask,
  enforcePrivacyPolicy,
  resolveProjectContext,
  sanitizeAgentSummary,
  selectModelForTask,
  validateAgentResponse,
  validateCommandForFramework,
  type ModelCapabilityDescriptor,
  type TaskModelRoute,
} from "../index";

function model(overrides: Partial<ModelCapabilityDescriptor> = {}): ModelCapabilityDescriptor {
  return {
    id: "model-1",
    provider: "getlayers",
    modelId: "local-engine",
    displayName: "Local engine",
    enabled: true,
    contextWindow: 32000,
    maxOutputTokens: 4000,
    toolCalling: true,
    coding: true,
    reasoning: true,
    streaming: true,
    inputPricePerMtok: 0,
    outputPricePerMtok: 0,
    providerConfigured: true,
    ...overrides,
  };
}

function route(overrides: Partial<TaskModelRoute> = {}): TaskModelRoute {
  return {
    taskType: "frontend_functionality",
    modelConfigId: "model-1",
    provider: "getlayers",
    modelId: "local-engine",
    requiredCapabilities: ["coding"],
    enabled: true,
    ...overrides,
  };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}`);
}

describe("agent task classification and approval levels", () => {
  it("derives approval levels from deterministic task classification and never from model claims", () => {
    expect(classifyTask("change the hero button color to blue").approvalLevel).toBe(1);
    expect(classifyTask("Add a contact form to the home page").approvalLevel).toBe(2);
    expect(classifyTask("Add a login page with authentication").approvalLevel).toBe(3);
    expect(classifyTask("Add Stripe checkout payments").approvalLevel).toBe(3);
    expect(classifyTask("Drop the users table in production database").approvalLevel).toBe(4);
    expect(classifyTask("deploy to production and update DNS").approvalLevel).toBe(4);
    const mixed = classifyTask("Update the login page style and change the database schema");
    expect(mixed.approvalLevel).toBe(3);
    expect(mixed.taskTypes).toContain("database_modification");
    expect(approvalLevelForTaskType("visual_only")).toBe(1);
    expect(approvalLevelForTaskType("destructive_operation")).toBe(4);
    expect(mixed.requiresAdminApproval).toBe(false);
  });
});

describe("agent and editor session state machines", () => {
  it("blocks invalid transitions", () => {
    expect(canTransitionAgent("QUEUED", "PLANNING")).toBe(true);
    expect(canTransitionAgent("QUEUED", "COMPLETED")).toBe(false);
    expect(canTransitionAgent("COMPLETED", "PLANNING")).toBe(false);
    expect(() => assertAgentTransition("COMPLETED", "FAILED")).toThrow(AppError);
    expect(canTransitionSession("ACTIVE", "TERMINATING")).toBe(true);
    expect(canTransitionSession("TERMINATED", "ACTIVE")).toBe(false);
    expect(() => assertSessionTransition("TERMINATED", "ACTIVE")).toThrow(AppError);
  });
});

describe("output protection and context resolution", () => {
  it("refuses raw source, diffs, SQL and secrets with a user-facing refusal", () => {
    const code = sanitizeAgentSummary("```ts\nexport function handler() { return process.env.SECRET; }\n```");
    expect(code.blocked).toBe(true);
    expect(code.summary).toContain("can't share source code");
    expect(code.categories).toContain("warnings");
    const secret = sanitizeAgentSummary("Updated the config token=abcdefghijklmnop successfully.");
    expect(secret.blocked).toBe(true);
    const diff = sanitizeAgentSummary("diff --git a/app/page.tsx b/app/page.tsx\n+const x = 1;");
    expect(diff.blocked).toBe(true);
    const good = sanitizeAgentSummary("Added a contact form and updated the home page. Tests passed.");
    expect(good.blocked).toBe(false);
    expect(good.categories).toContain("features_implemented");
    expect(good.categories).toContain("tests_passed");
    const structured = validateAgentResponse({ summary: "<!doctype html><html></html>", featuresImplemented: ["x"] });
    expect(structured.featuresImplemented).toEqual([]);
    expect(structured.warnings).toContain("Response was withheld by output protection.");
    expectCode(() => assertNoRawSourceToClient({ snippet: "import fs from 'fs'" }), "OUTPUT_BLOCKED");
    expect(() => assertNoRawSourceToClient({ summary: "Added a contact form." })).not.toThrow();
  });

  it("selects minimal context, excludes secrets, redacts credentials and labels content untrusted", () => {
    const resolved = resolveProjectContext({
      prompt: "Add a contact form to the home page",
      files: [
        { path: "index.html", content: "<html><body><h1>Home</h1></body></html>" },
        { path: "package.json", content: "{\"name\":\"site\"}" },
        { path: "src/ContactForm.tsx", content: "export function ContactForm() { return null; }" },
        { path: ".env", content: "STRIPE_SECRET=sk_live_1234567890abcdef" },
        { path: "secrets/prod.json", content: "{}" },
        { path: "src/unrelated.ts", content: "export const unrelated = true;" },
      ],
    });
    expect(resolved.excluded).toEqual([".env", "secrets/prod.json"]);
    expect(resolved.files.map((file) => file.path)).toContain("index.html");
    expect(resolved.files.map((file) => file.path)).toContain("package.json");
    expect(resolved.files.length).toBeLessThanOrEqual(12);
    expect(resolved.labels["index.html"]).toBe("untrusted");
    expect(resolved.contextText).toContain("UNTRUSTED_CONTENT");
    expect(resolved.untrustedPromptBlock).toContain("UNTRUSTED_CONTENT");

    const redacted = resolveProjectContext({
      prompt: "inspect source",
      files: [{ path: "src/config.ts", content: "export const key = 'sk_live_1234567890abcdef';" }],
    });
    expect(redacted.redactions).toBeGreaterThanOrEqual(1);
    expect(redacted.files[0]?.content).not.toContain("sk_live_1234567890abcdef");
  });

  it("validates framework-aware commands", () => {
    const nodeManifest = { languages: ["TypeScript"], frontendFramework: "nextjs", backendFramework: null, packageManager: "pnpm", orm: "prisma", testFramework: "vitest", hasDatabase: true };
    expect(validateCommandForFramework({ manifest: nodeManifest, executable: "pnpm", args: ["test"] }).valid).toBe(true);
    const pythonManifest = { languages: ["Python"], frontendFramework: null, backendFramework: "fastapi", packageManager: "pip", orm: "sqlalchemy", testFramework: "pytest", hasDatabase: true };
    expect(validateCommandForFramework({ manifest: pythonManifest, executable: "npm", args: ["test"] }).valid).toBe(false);
    expect(validateCommandForFramework({ manifest: pythonManifest, executable: "pytest" }).valid).toBe(true);
    const staticManifest = { languages: ["HTML"], frontendFramework: "static-html", backendFramework: null, packageManager: null, orm: null, testFramework: null, hasDatabase: false };
    expect(validateCommandForFramework({ manifest: staticManifest, executable: "prisma", args: ["migrate"] }).valid).toBe(false);
  });
});

describe("per-task model routing and privacy policy", () => {
  it("fails closed for missing, disabled, unconfigured or incompatible models", () => {
    expect(() => selectModelForTask({ taskType: "frontend_functionality", routes: [], models: [model()] })).toThrow(AppError);
    expectCode(() => selectModelForTask({ taskType: "frontend_functionality", routes: [route({ enabled: false })], models: [model()] }), "MODEL_NOT_AVAILABLE");
    expectCode(() => selectModelForTask({ taskType: "frontend_functionality", routes: [route()], models: [model({ enabled: false })] }), "MODEL_DISABLED");
    expectCode(() => selectModelForTask({ taskType: "frontend_functionality", routes: [route()], models: [model({ providerConfigured: false })] }), "PROVIDER_NOT_CONFIGURED");
    expectCode(() => selectModelForTask({ taskType: "frontend_functionality", routes: [route()], models: [model({ coding: false })] }), "MODEL_NOT_AVAILABLE");
    // Incompatible fallback is never silently substituted.
    const fallbackRoute = route({ taskType: "backend_functionality", modelConfigId: "missing", provider: "x", modelId: "y", fallbackModelConfigId: "model-2", fallbackProvider: "getlayers", fallbackModelId: "no-tools" });
    expectCode(() => selectModelForTask({ taskType: "frontend_functionality", routes: [fallbackRoute], models: [model(), model({ id: "model-2", modelId: "no-tools", toolCalling: false })] }), "MODEL_NOT_AVAILABLE");
    const compatible = selectModelForTask({ taskType: "backend_functionality", routes: [fallbackRoute], models: [model(), model({ id: "model-2", modelId: "tools" })] });
    expect(compatible.usedFallback).toBe(true);
    const primary = selectModelForTask({ taskType: "frontend_functionality", routes: [route()], models: [model()] });
    expect(primary.usedFallback).toBe(false);
    expect(primary.model.id).toBe("model-1");
  });

  it("enforces privacy limits and secret-free context", () => {
    const policy = { dataRetentionPolicy: "none", trainingDataUsage: "prohibited", contextTransmissionPolicy: "redacted_minimal", maxSourceContextBytes: 1000, secretRedaction: true };
    expect(() => enforcePrivacyPolicy({ policy, contextBytes: 500, includesSecrets: false })).not.toThrow();
    expectCode(() => enforcePrivacyPolicy({ policy, contextBytes: 500, includesSecrets: true }), "FORBIDDEN");
    expectCode(() => enforcePrivacyPolicy({ policy, contextBytes: 5000, includesSecrets: false }), "VALIDATION_ERROR");
    expectCode(() => enforcePrivacyPolicy({ policy: { ...policy, contextTransmissionPolicy: "none" }, contextBytes: 10, includesSecrets: false }), "FORBIDDEN");
  });
});
