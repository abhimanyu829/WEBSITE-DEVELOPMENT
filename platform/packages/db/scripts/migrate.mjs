#!/usr/bin/env node
/**
 * Applies packages/db/supabase/migrations/*.sql to the configured Postgres
 * database. Prefers the Supabase CLI (which tracks migration history); falls
 * back to psql when SUPABASE_DB_URL / DATABASE_URL is set.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../supabase/migrations");
const files = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql")).sort();

if (files.length === 0) {
  console.error("No migration files found in", migrationsDir);
  process.exit(1);
}

function has(command) {
  const probe = process.platform === "win32" ? "where" : "which";
  return spawnSync(probe, [command], { stdio: "ignore" }).status === 0;
}

const dbUrl = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;

if (has("supabase") && !process.env.FORCE_PSQL) {
  console.log("→ supabase db push");
  const result = spawnSync("supabase", ["db", "push", "--include-all"], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}

if (dbUrl && has("psql")) {
  for (const file of files) {
    console.log(`→ psql ${process.env.SUPABASE_DB_URL ? "SUPABASE_DB_URL" : "DATABASE_URL"} -f ${file}`);
    const result = spawnSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-f", join(migrationsDir, file)], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  process.exit(0);
}

console.error(
  [
    "Cannot apply migrations automatically: neither the Supabase CLI nor psql + DATABASE_URL is available.",
    "",
    "Options:",
    "  1. Install the Supabase CLI and run: supabase link --project-ref <ref> && pnpm db:migrate",
    "  2. Set DATABASE_URL (or SUPABASE_DB_URL) and install psql, then run: pnpm db:migrate",
    "  3. Paste packages/db/supabase/migrations/0001_init.sql into the Supabase SQL editor.",
    `Migration files: ${files.join(", ")}`,
  ].join("\n"),
);
process.exit(1);
