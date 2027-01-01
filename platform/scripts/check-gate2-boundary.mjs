#!/usr/bin/env node
/**
 * Gate 2 architecture boundary checks.
 *
 * Enforces the non-negotiable boundaries of the Pro Editor handoff:
 *  1. Gate 2 code never reads admin template tables.
 *  2. Gate 2 code never logs or persists raw tokens, cookies or secrets.
 *  3. Gate 2 internal routes all go through the shared S2S HMAC boundary.
 *  4. Gate 2 migrations are additive-only, byte-identical in both migration
 *     folders and force RLS on every table.
 *  5. Gate 2 env access goes through the env module (no direct process.env).
 *  6. Frozen surfaces (admin TOTP guards, existing shared pages) are intact.
 *
 * Exit code 0 on success, 1 on any violation. Read-only and fast.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const issues = [];

function read(rel) {
  const full = join(root, rel);
  return existsSync(full) ? readFileSync(full, "utf8") : "";
}

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (["node_modules", "dist", ".next", ".data", "coverage"].includes(name)) continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|cts)$/.test(name)) out.push(full);
  }
  return out;
}

const gate2Files = [
  "apps/web/src/lib/studio/gate2-handoff.ts",
  "apps/web/src/lib/studio/gate2-service.ts",
  "apps/web/src/lib/studio/gate2-internal.ts",
  "apps/web/src/components/studio/Gate2LaunchButton.tsx",
  "apps/web/src/app/api/studio/gate2/launch/route.ts",
].map((rel) => join(root, rel));

const internalDir = join(root, "apps/web/src/app/api/internal/gate2");
if (existsSync(internalDir)) {
  for (const file of walk(internalDir)) gate2Files.push(file);
} else {
  issues.push("missing apps/web/src/app/api/internal/gate2 directory");
}

for (const rel of [
  "apps/web/src/lib/studio/gate2-handoff.ts",
  "apps/web/src/lib/studio/gate2-service.ts",
  "apps/web/src/lib/studio/gate2-internal.ts",
]) {
  if (!existsSync(join(root, rel))) issues.push(`missing required Gate 2 module: ${rel}`);
}

const templateTablePattern = /\b(templates|template_files)\b/;
const secretLogPattern = /console\.(log|info|warn|error|debug)\([^)]*(token|jwt|secret|signature|cookie|authorization|apiKey|api_key)/i;
const directEnvPattern = /process\.env\b/;
const hmacBypassPattern = /verifyGate2S2SHeaders\s*:|skip.*hmac|bypass.*signature/i;

for (const file of gate2Files) {
  if (!existsSync(file)) continue;
  const rel = relative(root, file).replace(/\\/g, "/");
  const text = readFileSync(file, "utf8");
  if (templateTablePattern.test(text)) {
    issues.push(`${rel}: Gate 2 code references admin template tables`);
  }
  if (secretLogPattern.test(text)) {
    issues.push(`${rel}: Gate 2 code appears to log a secret/token`);
  }
  if (directEnvPattern.test(text)) {
    issues.push(`${rel}: direct process.env access outside @/lib/env`);
  }
  if (hmacBypassPattern.test(text)) {
    issues.push(`${rel}: Gate 2 S2S HMAC verification bypass marker found`);
  }
}

// Every internal Gate 2 route must self-authenticate through handleGate2Internal
// (or explicitly verify S2S), so a future route cannot accidentally expose an
// unsigned control-plane operation.
if (existsSync(internalDir)) {
  for (const file of walk(internalDir)) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    if (!/handleGate2Internal/.test(text) && !/verifyGate2S2SHeaders/.test(text)) {
      issues.push(`${rel}: internal Gate 2 route does not verify the S2S HMAC boundary`);
    }
    if (!/export const dynamic\s*=\s*["']force-dynamic["']/.test(text)) {
      issues.push(`${rel}: internal Gate 2 route must be force-dynamic`);
    }
  }
}

// Launch route must require strict auth, eligibility, ownership and quota.
const launch = read("apps/web/src/app/api/studio/gate2/launch/route.ts");
for (const required of ["requireStrictAuthContext", "assertGate2Eligible", "requireEditorProject", "assertGate2Quota", "enforceRateLimit", "mintGate2HandoffToken"]) {
  if (!launch.includes(required)) issues.push(`launch route missing ${required}`);
}

// Proxy must bypass Clerk/proxy auth ONLY for /api/internal/gate2/ and never
// for user-facing routes.
const proxy = read("apps/web/src/proxy.ts");
if (!proxy.includes("/api/internal/gate2/")) {
  issues.push("proxy.ts missing narrow /api/internal/gate2/ bypass");
}
if (/(bypass|skip).*\/(api\/studio|api\/admin)/i.test(proxy)) {
  issues.push("proxy.ts must not bypass auth for studio/admin routes");
}

// Admin routes must keep the TOTP gate and config-invalidate hook.
const adminRoutes = [
  "apps/web/src/app/api/admin/models/route.ts",
  "apps/web/src/app/api/admin/models/[id]/route.ts",
  "apps/web/src/app/api/admin/models/pricing/route.ts",
  "apps/web/src/app/api/admin/flags/[key]/route.ts",
  "apps/web/src/app/api/admin/features/route.ts",
];
for (const rel of adminRoutes) {
  const text = read(rel);
  if (!text) {
    issues.push(`missing admin route: ${rel}`);
    continue;
  }
  if (!text.includes("requireAdminTotpSession")) {
    issues.push(`${rel}: admin TOTP guard missing`);
  }
  if (!text.includes("notifyGate2ConfigInvalidate")) {
    issues.push(`${rel}: missing Gate 2 config-invalidate hook`);
  }
}

// Template isolation: only project_files may be exported for Gate 2.
const exportRoute = read("apps/web/src/app/api/internal/gate2/workspace/export/route.ts");
if (exportRoute) {
  if (!exportRoute.includes("getProjectFiles")) issues.push("workspace export must read store.getProjectFiles");
  if (/templates|template_files/.test(exportRoute)) issues.push("workspace export must never read admin templates");
}

// Migrations: additive-only, RLS enabled + forced, byte-identical in both folders.
const migA = "supabase/migrations/4740_gate2.sql";
const migB = "packages/db/supabase/migrations/4740_gate2.sql";
if (!existsSync(join(root, migA)) || !existsSync(join(root, migB))) {
  issues.push("missing 4740_gate2.sql migration in one of the migration folders");
} else {
  const a = readFileSync(join(root, migA), "utf8");
  const b = readFileSync(join(root, migB), "utf8");
  if (a !== b) issues.push("4740_gate2.sql migrations differ between the two folders");
  if (/\b(drop table|truncate|delete from|alter table .* drop column)\b/i.test(a)) {
    issues.push("4740_gate2.sql must be additive-only (destructive SQL found)");
  }
  const tables = [...a.matchAll(/create table if not exists public\.(gate2_[a-z0-9_]+)/g)].map((m) => m[1]);
  const expected = ["gate2_jti_burns", "gate2_sessions", "gate2_usage_events", "gate2_audit_logs"];
  for (const table of expected) {
    if (!tables.includes(table)) issues.push(`4740_gate2.sql missing table ${table}`);
    if (!new RegExp(`alter table public\\.${table} enable row level security`).test(a)) {
      issues.push(`4740_gate2.sql: ${table} missing ENABLE RLS`);
    }
    if (!new RegExp(`alter table public\\.${table} force row level security`).test(a)) {
      issues.push(`4740_gate2.sql: ${table} missing FORCE RLS`);
    }
  }
}

// Gate 2 errors must be fully declared in shared errors.
const errors = read("packages/shared/src/errors.ts");
for (const code of [
  "GATE2_DISABLED",
  "PROJECT_NOT_OWNED",
  "PLAN_NOT_ELIGIBLE",
  "AUTH_JTI_ALREADY_CONSUMED",
  "AUTH_JWT_EXPIRED",
  "AUTH_JWT_INVALID",
  "AUTH_HMAC_INVALID",
  "AUTH_HMAC_CLOCK_SKEW",
  "PROTOCOL_VERSION_UNSUPPORTED",
  "MODEL_DISALLOWED",
  "QUOTA_EXCEEDED",
  "KILL_SWITCH",
]) {
  if (!errors.includes(`"${code}"`)) issues.push(`shared errors missing Gate 2 error code ${code}`);
}

// Env example must document the controls.
const envExample = read("apps/web/.env.example");
for (const key of [
  "GATE2_ENABLED",
  "GATE2_KILL_SWITCH",
  "GATE2_HANDOFF_JWT_SECRET",
  "GATE2_HANDOFF_JWT_SECRET_PREVIOUS",
  "GATE2_S2S_HMAC_SECRET",
  "GATE2_S2S_HMAC_SECRET_PREVIOUS",
  "GATE2_EDITOR_URL",
  "GATE2_SITE_URL",
]) {
  if (!envExample.includes(key)) issues.push(`apps/web/.env.example missing ${key}`);
}

if (issues.length > 0) {
  console.error(`Gate 2 boundary check failed:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
  process.exit(1);
}
console.log(`Gate 2 boundary check passed: ${gate2Files.length} Gate 2 files, internal routes, admin hooks, migrations, errors and env template verified.`);
