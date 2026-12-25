import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AppError } from "@getlayers/shared";

export const skillManifestSchema = z.object({
  key: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(120),
  version: z.string().trim().min(1).max(40),
  description: z.string().trim().max(500),
  instructions: z.string().trim().min(10).max(8000),
  permissions: z.array(z.string().trim().min(1).max(120)).max(50),
  dependencies: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
});

export type SkillManifest = z.infer<typeof skillManifestSchema>;

export interface BuiltInSkillDefinition {
  key: string;
  name: string;
  description: string;
  permissions: string[];
  dependencies: string[];
  instructions: string;
}

const SKILL_DEFINITIONS: BuiltInSkillDefinition[] = [
  { key: "nextjs-development", name: "Next.js development", description: "Build and modify Next.js App Router applications.", permissions: ["files.read", "files.write", "framework.nextjs"], dependencies: [], instructions: "Follow Next.js App Router conventions: server components by default, client components only where interactivity is needed, keep route handlers in app/api, and never expose server secrets to client bundles." },
  { key: "react-ui-engineering", name: "React UI engineering", description: "Create accessible, responsive React components.", permissions: ["files.read", "files.write", "ui.edit"], dependencies: [], instructions: "Build accessible, responsive React components with semantic markup, keyboard support and minimal state." },
  { key: "tailwind-design", name: "Tailwind design", description: "Implement polished Tailwind CSS interfaces.", permissions: ["files.read", "files.write", "ui.edit"], dependencies: [], instructions: "Use Tailwind utility classes consistently with responsive breakpoints and design tokens; avoid ad-hoc inline style values." },
  { key: "backend-api-development", name: "Backend API development", description: "Create and update backend HTTP routes.", permissions: ["files.read", "files.write", "backend.edit"], dependencies: [], instructions: "Validate all request bodies with schemas, derive tenant identity from authenticated claims, return typed error responses and never trust client org ids." },
  { key: "database-engineering", name: "Database engineering", description: "Design schemas, migrations and queries.", permissions: ["files.read", "files.write", "database.edit"], dependencies: [], instructions: "Write reversible, additive migrations; include tenant columns and row level security; never destructively drop columns or tables without explicit approval." },
  { key: "supabase-integration", name: "Supabase integration", description: "Integrate Supabase database and auth.", permissions: ["connector.use", "files.read", "files.write"], dependencies: ["database-engineering"], instructions: "Use the Supabase connector only with a session-scoped grant; never reveal service role keys or connection strings; prefer parameterized queries." },
  { key: "stripe-integration", name: "Stripe integration", description: "Add Stripe checkout and billing.", permissions: ["connector.use", "files.read", "files.write"], dependencies: [], instructions: "Use Stripe connector actions only with session grants, verify webhook signatures on the server and never expose secret keys." },
  { key: "razorpay-integration", name: "Razorpay integration", description: "Add Razorpay checkout and billing.", permissions: ["connector.use", "files.read", "files.write"], dependencies: [], instructions: "Verify Razorpay signatures server-side and keep key secrets out of client code." },
  { key: "deployment-automation", name: "Deployment automation", description: "Prepare deployment configuration.", permissions: ["files.read", "files.write", "deployment.configure"], dependencies: [], instructions: "Produce portable build configuration and environment templates without secret values." },
  { key: "accessibility-testing", name: "Accessibility testing", description: "Audit and improve accessibility.", permissions: ["files.read", "files.write", "testing.run"], dependencies: [], instructions: "Check landmarks, labels, contrast, focus order and keyboard operation." },
  { key: "seo-engineering", name: "SEO engineering", description: "Improve metadata and search visibility.", permissions: ["files.read", "files.write"], dependencies: [], instructions: "Add descriptive metadata, canonical URLs, semantic headings and sitemap entries." },
  { key: "performance-optimization", name: "Performance optimization", description: "Improve runtime and asset performance.", permissions: ["files.read", "files.write"], dependencies: [], instructions: "Reduce bundle work, lazy-load non-critical assets and measure before claiming improvements." },
  { key: "security-review", name: "Security review", description: "Review code and configuration for security risks.", permissions: ["files.read"], dependencies: [], instructions: "Identify secret exposure, injection, missing auth checks and unsafe defaults; report findings without disclosing secrets." },
  { key: "unit-testing", name: "Unit testing", description: "Write and run unit tests.", permissions: ["files.read", "files.write", "testing.run"], dependencies: [], instructions: "Add deterministic unit tests for changed behavior and run them through the terminal broker." },
  { key: "e2e-testing", name: "E2E testing", description: "Write and run end-to-end tests.", permissions: ["files.read", "files.write", "testing.run"], dependencies: ["unit-testing"], instructions: "Write end-to-end tests for user-facing flows and run them only in an isolated sandbox." },
];

export function computeManifestHash(manifest: SkillManifest): string {
  const canonical = JSON.stringify({
    key: manifest.key,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    instructions: manifest.instructions,
    permissions: [...manifest.permissions].sort(),
    dependencies: [...manifest.dependencies].sort(),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function validateSkillManifest(input: unknown): SkillManifest {
  const parsed = skillManifestSchema.safeParse(input);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", "Skill manifest is invalid.", 400, parsed.error.issues.slice(0, 5));
  return parsed.data;
}

export function getBuiltInSkills(): Array<SkillManifest & { integrityHash: string }> {
  return SKILL_DEFINITIONS.map((def) => {
    const manifest: SkillManifest = {
      key: def.key,
      name: def.name,
      version: "1.0.0",
      description: def.description,
      instructions: def.instructions,
      permissions: def.permissions,
      dependencies: def.dependencies,
    };
    return { ...manifest, integrityHash: computeManifestHash(manifest) };
  });
}

export function getBuiltInSkill(key: string): (SkillManifest & { integrityHash: string }) | null {
  return getBuiltInSkills().find((skill) => skill.key === key) ?? null;
}

/** Verifies stored manifest integrity; tampering throws INTEGRITY_MISMATCH. */
export function verifySkillIntegrity(manifest: unknown, expectedHash: string): SkillManifest {
  const parsed = validateSkillManifest(manifest);
  const actual = computeManifestHash(parsed);
  const actualBuf = Buffer.from(actual, "utf8");
  const expectedBuf = Buffer.from(expectedHash || "", "utf8");
  const matches = expectedBuf.length === actualBuf.length && timingSafeEqual(actualBuf, expectedBuf);
  if (!expectedHash || !matches) {
    throw new AppError("INTEGRITY_MISMATCH", "Skill manifest integrity check failed. The skill was modified or corrupted.", 409, { skill: parsed.key });
  }
  return parsed;
}

export function skillPermissionsForManifest(manifest: SkillManifest): string[] {
  return manifest.permissions;
}

export function checkSkillDependencies(manifest: SkillManifest, enabledKeys: Set<string>): { ok: boolean; missing: string[] } {
  const missing = manifest.dependencies.filter((dep) => !enabledKeys.has(dep));
  return { ok: missing.length === 0, missing };
}
