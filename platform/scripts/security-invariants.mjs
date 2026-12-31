#!/usr/bin/env node
/**
 * Static security/architecture invariants checked in CI:
 *  1. Only env modules may read process.env (packages/shared/src/env.ts,
 *     apps/web/src/lib/env.ts, env.client.ts, apps/mcp|worker/src/env.ts).
 *  2. packages/shared and packages/db contain no explicit `any` types.
 *  3. The RLS gate passes (every public table ENABLE + FORCE row level security).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const issues = [];

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (["node_modules", "dist", ".next", ".data", "coverage", "__tests__", "scripts", "rls-tests", "e2e", "public"].includes(name)) continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts)$/.test(name)) out.push(full);
  }
  return out;
}

const envAllowed = new Set([
  "packages/shared/src/env.ts",
  "packages/config/src/env.ts",
  "apps/web/src/lib/env.ts",
  "apps/web/src/lib/env.client.ts",
  "apps/mcp/src/env.ts",
  "apps/worker/src/env.ts",
]);

const sources = [
  ...walk(join(root, "apps/web/src")),
  ...walk(join(root, "apps/mcp/src")),
  ...walk(join(root, "apps/worker/src")),
  ...walk(join(root, "packages/shared/src")),
  ...walk(join(root, "packages/db/src")),
  ...walk(join(root, "packages/ai/src")),
  ...walk(join(root, "packages/sandbox/src")),
  ...walk(join(root, "packages/deploy/src")),
  ...walk(join(root, "packages/connectors/src")),
  ...walk(join(root, "packages/domains/src")),
  ...walk(join(root, "packages/cloudflare/src")),
  ...walk(join(root, "packages/context-security/src")),
  ...walk(join(root, "packages/skills/src")),
  ...walk(join(root, "packages/agent-runtime/src")),
  ...walk(join(root, "packages/agent-terminal/src")),
  ...walk(join(root, "packages/tool-gateway/src")),
  ...walk(join(root, "packages/preview-stream/src")),
  ...walk(join(root, "packages/threat-detection/src")),
  ...walk(join(root, "packages/emergency-control/src")),
  ...walk(join(root, "packages/agent-graph/src")),
  ...walk(join(root, "packages/agent-registry/src")),
  ...walk(join(root, "packages/skills-registry/src")),
  ...walk(join(root, "packages/prompt-library/src")),
  ...walk(join(root, "packages/connector-gateway/src")),
  ...walk(join(root, "packages/observability/src")),
  ...walk(join(root, "packages/config/src")),
  ...walk(join(root, "packages/sandbox-adapters/src")),
  ...walk(join(root, "packages/deployment-targets/src")),
  ...walk(join(root, "packages/load-balancer/src")),
  ...walk(join(root, "packages/subdomains/src")),
  ...walk(join(root, "packages/cloudflare-tunnels/src")),
  ...walk(join(root, "packages/custom-model-providers/src")),
  ...walk(join(root, "packages/admin-access/src")),
  ...walk(join(root, "packages/admin-totp/src")),
  ...walk(join(root, "packages/studio-workspace/src")),
  ...walk(join(root, "packages/studio-code-intel/src")),
  ...walk(join(root, "packages/studio-vision/src")),
  ...walk(join(root, "packages/studio-testing/src")),
  ...walk(join(root, "packages/studio-agent/src")),
  ...walk(join(root, "packages/email-core/src")),
  ...walk(join(root, "packages/email-templates/src")),
  ...walk(join(root, "packages/email-automation/src")),
  ...walk(join(root, "packages/email-analytics/src")),
];

for (const file of sources) {
  const rel = relative(root, file).replace(/\\/g, "/");
  const text = readFileSync(file, "utf8");
  if (!envAllowed.has(rel) && /process\.env\b/.test(text)) {
    issues.push(`${rel}: direct process.env access outside an env module`);
  }
  if ((rel.startsWith("packages/shared/") || rel.startsWith("packages/db/")) && /(:\s*any\b|<any>|as any\b|any\[\])/.test(text)) {
    issues.push(`${rel}: explicit any type in shared/db`);
  }
}

const rls = spawnSync(process.execPath, [join(root, "packages/db/scripts/check-rls.mjs")], { encoding: "utf8" });
if (rls.status !== 0) issues.push(`RLS gate failed: ${(rls.stderr || rls.stdout || "").trim().split("\n")[0]}`);

if (issues.length > 0) {
  console.error(`Security invariants failed:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
  process.exit(1);
}
console.log(`✓ Security invariants passed: ${sources.length} source files checked, env isolation + zero-any + RLS ENABLE/FORCE gates green.`);
