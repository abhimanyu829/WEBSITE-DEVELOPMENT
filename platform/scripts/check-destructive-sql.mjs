#!/usr/bin/env node
/**
 * Scans SQL migrations for destructive statements that require an explicit
 * rollout plan (drop table, drop column, truncate, drop-type column changes).
 * Policy/trigger/index drops are allowed. Add `-- safe-migration: allow-destructive`
 * on the line (with a reason in the PR) to override intentionally.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dirs = [join(root, "packages/db/supabase/migrations"), join(root, "supabase/migrations")];
const patterns = [
  /\bdrop\s+table\b/i,
  /\bdrop\s+column\b/i,
  /\btruncate\b/i,
  /\balter\s+column\s+\S+\s+drop\b/i,
  /\bdrop\s+schema\b/i,
];
const allowMarker = /safe-migration:\s*allow-destructive/i;

let files = [];
for (const dir of new Set(dirs)) {
  try {
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".sql")) files.push(join(dir, file));
    }
  } catch {
    // directory not present
  }
}

if (files.length === 0) {
  console.log("No SQL migration files found — nothing to scan.");
  process.exit(0);
}

const findings = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("--") || allowMarker.test(line)) return;
    if (patterns.some((pattern) => pattern.test(line))) {
      findings.push(`${file.replace(root, ".")}:${index + 1}: ${trimmed}`);
    }
  });
}

if (findings.length > 0) {
  console.error(`Destructive SQL patterns found. Split into an expand/contract migration or annotate with "-- safe-migration: allow-destructive" and a rollout plan:\n${findings.join("\n")}`);
  process.exit(1);
}
console.log(`✓ Destructive SQL gate passed (${files.length} migration file(s) scanned).`);
