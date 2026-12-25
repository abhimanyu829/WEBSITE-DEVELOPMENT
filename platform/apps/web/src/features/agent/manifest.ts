import { createHash } from "node:crypto";
import { getStore } from "@getlayers/db";
import { AppError } from "@getlayers/shared";
import { ensureAgentSeed } from "@/features/agent/bootstrap";

export interface ProjectIntelligenceManifest {
  languages: string[];
  frontendFramework: string | null;
  backendFramework: string | null;
  applicationStructure: string;
  renderingStrategy: string;
  routingArchitecture: string;
  authSystem: string | null;
  authorizationSystem: string | null;
  databaseTechnology: string | null;
  orm: string | null;
  apiArchitecture: string | null;
  stateManagement: string | null;
  dependencyManager: string | null;
  testingFramework: string | null;
  buildFramework: string | null;
  deploymentRequirements: string[];
  externalServiceDependencies: string[];
  environmentConfigurationRequirements: string[];
  hasDatabase: boolean;
  hasNextAppDir: boolean;
  hasTests: boolean;
}

export interface ManifestSummary {
  version: number;
  languages: string[];
  frontendFramework: string | null;
  backendFramework: string | null;
  packageManager: string | null;
  orm: string | null;
  testingFramework: string | null;
  renderingStrategy: string;
  routingArchitecture: string;
}

function parseJson(content: string | undefined): Record<string, unknown> {
  if (!content) return {};
  try {
    const parsed = JSON.parse(content) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function depsOf(pkg: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["dependencies", "devDependencies", "peerDependencies"]) {
    const group = pkg[key];
    if (group && typeof group === "object") {
      for (const [name, version] of Object.entries(group as Record<string, unknown>)) out[name] = String(version);
    }
  }
  return out;
}

/** Discovers the actual stack from the file tree. Never assumes Next.js just because React is mentioned. */
export function detectProjectManifest(files: Array<{ path: string; content: string }>): ProjectIntelligenceManifest {
  const paths = files.map((file) => file.path.replace(/\\/g, "/"));
  const byPath = new Map<string, string>();
  for (const file of files) byPath.set(file.path.replace(/\\/g, "/"), file.content);
  const pkg = parseJson(byPath.get("package.json"));
  const deps = depsOf(pkg);
  const depNames = Object.keys(deps);
  const languages = new Set<string>();
  for (const path of paths) {
    if (/\.(tsx?|mts|cts)$/i.test(path)) languages.add("TypeScript");
    else if (/\.(jsx?|mjs|cjs)$/i.test(path)) languages.add("JavaScript");
    else if (/\.py$/i.test(path)) languages.add("Python");
    else if (/\.go$/i.test(path)) languages.add("Go");
    else if (/\.rs$/i.test(path)) languages.add("Rust");
    else if (/\.html?$/i.test(path)) languages.add("HTML");
    else if (/\.css$/i.test(path)) languages.add("CSS");
    else if (/\.sql$/i.test(path)) languages.add("SQL");
    if (path === "prisma/schema.prisma") {
      languages.add("TypeScript");
    }
  }
  if (languages.size === 0) languages.add("Unknown");
  if (depNames.includes("next") || paths.some((p) => p.startsWith("next.config."))) languages.add("TypeScript");

  const hasNextAppDir = paths.some((p) => p.startsWith("app/"));
  const isNext = depNames.includes("next") || paths.some((p) => p.startsWith("next.config.")) || hasNextAppDir;
  const isRemix = depNames.some((d) => d.startsWith("@remix-run/"));
  const isAstro = depNames.includes("astro") || paths.some((p) => p.startsWith("astro.config."));
  const isVite = depNames.includes("vite");
  const hasPackageJson = Boolean(byPath.has("package.json"));
  const frontendFramework = isNext ? "nextjs" : isRemix ? "remix" : isAstro ? "astro" : isVite && depNames.includes("react") ? "vite-react" : depNames.includes("react") ? "react" : paths.some((p) => p.endsWith(".html")) ? "static-html" : null;
  const backendFramework = isNext && paths.some((p) => p.includes("/api/") || p.startsWith("app/api/")) ? "nextjs-api" : depNames.includes("express") ? "express" : paths.some((p) => p.endsWith("main.py")) && (depNames.includes("fastapi") || files.some((f) => /fastapi/i.test(f.content))) ? "fastapi" : depNames.includes("fastify") ? "fastify" : paths.some((p) => p.endsWith(".py")) ? "python" : depNames.includes("koa") ? "koa" : null;
  const hasPrisma = paths.some((p) => p === "prisma/schema.prisma" || p.startsWith("prisma/")) || depNames.some((d) => d === "prisma" || d === "@prisma/client");
  const hasDrizzle = depNames.some((d) => d.startsWith("drizzle-orm")) || paths.some((p) => p.startsWith("drizzle.config."));
  const hasAlembic = paths.some((p) => p.includes("alembic.ini") || p.startsWith("alembic/"));
  const orm = hasPrisma ? "prisma" : hasDrizzle ? "drizzle" : hasAlembic ? "alembic" : null;
  const databaseTechnology = hasPrisma ? "postgresql" : hasDrizzle ? "sql/postgresql" : hasAlembic ? "sql/python" : paths.some((p) => /\.sql$/i.test(p)) ? "sql" : paths.some((p) => /sqlite/i.test(p)) ? "sqlite" : null;
  const hasDatabase = Boolean(orm || databaseTechnology || paths.some((p) => /migrations?\//i.test(p)));
  const dependencyManager = paths.includes("pnpm-lock.yaml") ? "pnpm" : paths.includes("yarn.lock") ? "yarn" : paths.includes("package-lock.json") ? "npm" : paths.includes("bun.lockb") || paths.includes("bun.lock") ? "bun" : paths.includes("pom.xml") ? "maven" : paths.includes("build.gradle") ? "gradle" : paths.includes("requirements.txt") ? "pip" : paths.includes("pyproject.toml") ? "uv" : paths.includes("go.mod") ? "go" : paths.includes("Cargo.toml") ? "cargo" : hasPackageJson ? "npm" : null;
  const testingFramework = depNames.includes("vitest") || paths.some((p) => /vitest\.config\./i.test(p)) ? "vitest" : depNames.includes("jest") ? "jest" : depNames.some((d) => d.startsWith("@playwright/test") || d === "playwright") ? "playwright" : depNames.includes("pytest") || paths.some((p) => /pytest\.ini|conftest\.py/i.test(p)) ? "pytest" : null;
  const buildFramework = isNext ? "next" : isVite ? "vite" : isAstro ? "astro" : isRemix ? "remix" : paths.some((p) => p.endsWith("vite.config.ts")) ? "vite" : paths.some((p) => p.endsWith("Makefile")) ? "make" : hasPackageJson ? "npm-scripts" : paths.some((p) => p.endsWith(".html")) ? "static-html" : null;
  const externalSet = new Set<string>();
  for (const name of depNames) {
    if (/supabase/i.test(name)) externalSet.add("supabase");
    if (/stripe/i.test(name)) externalSet.add("stripe");
    if (/razorpay/i.test(name)) externalSet.add("razorpay");
    if (/clerk/i.test(name)) externalSet.add("clerk");
    if (/openai|anthropic|google-generativeai|openrouter/i.test(name)) externalSet.add("ai-model-provider");
    if (/cloudflare/i.test(name)) externalSet.add("cloudflare");
  }
  const envRequirements = Array.from(byPath.keys()).filter((p) => p === ".env.example" || p === ".env.sample").flatMap((p) => (byPath.get(p) ?? "").split(/\r?\n/).map((line) => /^([A-Z][A-Z0-9_]+)=/.exec(line)?.[1]).filter((v): v is string => Boolean(v)));
  const stateManagement = depNames.includes("zustand") ? "zustand" : depNames.includes("redux") || depNames.includes("@reduxjs/toolkit") ? "redux" : depNames.includes("jotai") ? "jotai" : depNames.includes("mobx") ? "mobx" : hasNextAppDir ? "react-server-state" : depNames.includes("react") ? "react-state" : null;
  const authSystem = depNames.some((d) => d.startsWith("@clerk") || d === "next-auth" || d === "@auth/core") || paths.some((p) => /auth/i.test(p)) ? "auth-library" : null;
  const authorizationSystem = paths.some((p) => /middleware\.(ts|js)$/.test(p)) || paths.some((p) => /polic/i.test(p)) ? "middleware/policy" : null;
  const apiArchitecture = paths.some((p) => p.startsWith("app/api/")) || paths.some((p) => p.startsWith("pages/api/")) ? "app-router-route-handlers" : depNames.includes("express") ? "express-routes" : backendFramework === "fastapi" ? "fastapi-routes" : null;
  const renderingStrategy = isNext ? (hasNextAppDir ? "nextjs-app-router" : "nextjs-pages-router") : isAstro ? "static-islands" : isVite || depNames.includes("react") ? "spa" : paths.some((p) => p.endsWith(".html")) ? "static-html" : "unknown";
  const routingArchitecture = hasNextAppDir ? "file-system-app-router" : paths.some((p) => p.startsWith("app/")) ? "app-router" : paths.some((p) => p.startsWith("pages/")) ? "pages-router" : isVite ? "client-router" : "single-page";
  const applicationStructure = hasNextAppDir ? "next-app" : paths.some((p) => p.startsWith("src/")) ? "src-directory" : "root";
  const deploymentRequirements = isNext ? ["node-runtime", "next-build"] : isVite ? ["static-assets", "vite-build"] : paths.some((p) => p.endsWith(".html")) ? ["static-hosting"] : backendFramework ? ["node-or-python-runtime"] : ["static-hosting"];

  return {
    languages: Array.from(languages),
    frontendFramework,
    backendFramework,
    applicationStructure,
    renderingStrategy,
    routingArchitecture,
    authSystem,
    authorizationSystem,
    databaseTechnology,
    orm,
    apiArchitecture,
    stateManagement,
    dependencyManager,
    testingFramework,
    buildFramework,
    deploymentRequirements,
    externalServiceDependencies: Array.from(externalSet),
    environmentConfigurationRequirements: Array.from(new Set(envRequirements)),
    hasDatabase,
    hasNextAppDir,
    hasTests: Boolean(testingFramework),
  };
}

export function manifestContentHash(files: Array<{ path: string; content: string }>): string {
  return createHash("sha256")
    .update([...files].sort((a, b) => a.path.localeCompare(b.path)).map((f) => `${f.path}\0${f.content}`).join("\n"))
    .digest("hex");
}

export function manifestSummary(manifest: ProjectIntelligenceManifest, version: number): ManifestSummary {
  return {
    version,
    languages: manifest.languages,
    frontendFramework: manifest.frontendFramework,
    backendFramework: manifest.backendFramework,
    packageManager: manifest.dependencyManager,
    orm: manifest.orm,
    testingFramework: manifest.testingFramework,
    renderingStrategy: manifest.renderingStrategy,
    routingArchitecture: manifest.routingArchitecture,
  };
}

/** Generates/versions the manifest server-side. Raw manifest contents are never returned by the user-facing summary. */
export async function refreshProjectManifest(input: { orgId: string; projectId: string; files?: Array<{ path: string; content: string }> }): Promise<{ manifest: ProjectIntelligenceManifest; version: number; contentHash: string; record: Record<string, unknown>; created: boolean }> {
  await ensureAgentSeed();
  const store = getStore();
  const files = input.files ?? (await store.getProjectFiles(input.projectId)).map((file) => ({ path: file.path, content: file.content }));
  const hash = manifestContentHash(files);
  const latest = await store.list<Record<string, unknown>>("project_intelligence_manifests", { org_id: input.orgId, project_id: input.projectId }, { orderBy: "version", ascending: false, limit: 1 });
  if (latest[0] && String(latest[0].content_hash) === hash && latest[0].status === "active") {
    return { manifest: latest[0].manifest as ProjectIntelligenceManifest, version: Number(latest[0].version), contentHash: hash, record: latest[0], created: false };
  }
  const manifest = detectProjectManifest(files);
  const version = Number(latest[0]?.version ?? 0) + 1;
  const record = await store.insertRow("project_intelligence_manifests", {
    org_id: input.orgId,
    project_id: input.projectId,
    version,
    manifest,
    content_hash: hash,
    status: "active",
    metadata: { fileCount: files.length, generatedAt: new Date().toISOString() },
  });
  return { manifest, version, contentHash: hash, record, created: true };
}

export async function getProjectManifestSummary(orgId: string, projectId: string): Promise<ManifestSummary> {
  const store = getStore();
  const project = await store.getProjectForOrg(projectId, orgId);
  if (!project) throw new AppError("NOT_FOUND", "Project not found.", 404);
  const result = await refreshProjectManifest({ orgId, projectId });
  return manifestSummary(result.manifest, result.version);
}

export function validateFullstackToolForManifest(tool: string, manifest: ProjectIntelligenceManifest): { valid: boolean; code: string; reason: string } {
  const backendTools = ["create_api_route", "update_api_route", "create_server_action", "add_middleware", "add_auth_flow", "add_webhook", "add_background_job", "add_scheduled_task"];
  const databaseTools = ["create_migration", "create_table", "add_column", "add_index", "add_constraint", "create_seed", "update_query"];
  const frontendTools = ["create_component", "update_component", "update_page", "add_route", "update_layout", "add_animation", "update_theme", "update_responsive_behavior"];
  const authTools = ["configure_auth_provider", "add_protected_route", "add_role_policy", "add_permission_check"];
  const integrationTools = ["use_connector", "configure_webhook_endpoint", "add_email_sender", "add_payment_flow"];
  if (frontendTools.includes(tool)) {
    if (manifest.frontendFramework === "static-html" && ["add_route", "update_layout"].includes(tool)) return { valid: true, code: "OK", reason: "Static HTML supports page markup edits." };
    if (!manifest.frontendFramework && !manifest.languages.some((l) => ["Html", "HTML", "TypeScript", "JavaScript"].includes(l))) return { valid: false, code: "INVALID_FOR_FRAMEWORK", reason: "Project has no supported frontend framework." };
    return { valid: true, code: "OK", reason: "Frontend tool valid for framework." };
  }
  if (backendTools.includes(tool)) {
    if (!manifest.backendFramework && manifest.frontendFramework === "static-html") return { valid: false, code: "INVALID_FOR_FRAMEWORK", reason: "Backend tool requires a backend framework; this project is static HTML." };
    if (!manifest.backendFramework && manifest.frontendFramework !== "nextjs") return { valid: false, code: "INVALID_FOR_FRAMEWORK", reason: "Backend tool requires a detected backend framework." };
    return { valid: true, code: "OK", reason: "Backend tool valid for framework." };
  }
  if (databaseTools.includes(tool)) {
    if (!manifest.hasDatabase && !manifest.orm) return { valid: false, code: "INVALID_FOR_FRAMEWORK", reason: "Database tool requires an ORM or database technology in the manifest." };
    return { valid: true, code: "OK", reason: "Database tool valid for manifest database stack." };
  }
  if (authTools.includes(tool)) {
    if (!manifest.backendFramework && manifest.frontendFramework === "static-html") return { valid: false, code: "INVALID_FOR_FRAMEWORK", reason: "Authentication tooling requires a server-capable framework." };
    return { valid: true, code: "OK", reason: "Auth tool valid for framework." };
  }
  if (integrationTools.includes(tool)) return { valid: true, code: "OK", reason: "Integration tool requires a session-scoped connector grant at execution." };
  return { valid: false, code: "VALIDATION_ERROR", reason: `Unknown tool "${tool}".` };
}

export const FULLSTACK_TOOL_DEFINITIONS = [
  "create_component", "update_component", "update_page", "add_route", "update_layout", "add_animation", "update_theme", "update_responsive_behavior",
  "create_api_route", "update_api_route", "create_server_action", "add_middleware", "add_auth_flow", "add_webhook", "add_background_job", "add_scheduled_task",
  "create_migration", "create_table", "add_column", "add_index", "add_constraint", "create_seed", "update_query",
  "configure_auth_provider", "add_protected_route", "add_role_policy", "add_permission_check",
  "use_connector", "configure_webhook_endpoint", "add_email_sender", "add_payment_flow",
] as const;
