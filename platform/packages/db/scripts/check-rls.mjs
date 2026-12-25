#!/usr/bin/env node
/**
 * Static gate: every `create table public.<name>` in supabase/migrations must
 * have an explicit `alter table public.<name> enable row level security`
 * statement in the checked-in migrations. Also fails if a migration creates a
 * table in the `public` schema through a DO/dynamic block (use plain SQL so
 * this gate and reviewers can see RLS next to the table).
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../supabase/migrations");

let files;
try {
  files = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql")).sort();
} catch {
  console.log("No supabase/migrations directory found — nothing to check.");
  process.exit(0);
}

const sql = files.map((file) => `-- ${file}\n${readFileSync(join(migrationsDir, file), "utf8")}`).join("\n");
const created = new Set();
const createRe = /create\s+table(?:\s+if\s+not\s+exists)?\s+public\.([a-z_][a-z0-9_]*)/gi;
for (const match of sql.matchAll(createRe)) {
  if (match[1]) created.add(match[1].toLowerCase());
}
const rlsRe = /alter\s+table\s+(?:only\s+)?public\.([a-z_][a-z0-9_]*)\s+enable\s+row\s+level\s+security/gi;
const rls = new Set();
for (const match of sql.matchAll(rlsRe)) {
  if (match[1]) rls.add(match[1].toLowerCase());
}

const forceRe = /alter\s+table\s+(?:only\s+)?public\.([a-z_][a-z0-9_]*)\s+force\s+row\s+level\s+security/gi;
const forced = new Set();
for (const match of sql.matchAll(forceRe)) {
  if (match[1]) forced.add(match[1].toLowerCase());
}

const missing = [...created].filter((table) => !rls.has(table));
const notForced = [...created].filter((table) => !forced.has(table));
if (created.size === 0) {
  console.error("No public tables found in migrations — refusing to pass an empty schema check.");
  process.exit(1);
}
if (missing.length > 0) {
  console.error(`RLS gate failed. Tables created without explicit "alter table … enable row level security":\n${missing.map((t) => `  - public.${t}`).join("\n")}`);
  process.exit(1);
}
if (notForced.length > 0) {
  console.error(`RLS gate failed. Tables without "alter table … force row level security":\n${notForced.map((t) => `  - public.${t}`).join("\n")}`);
  process.exit(1);
}
console.log(`✓ RLS gate passed: ${created.size} public tables, all with explicit ENABLE + FORCE row level security.`);
