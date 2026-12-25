/**
 * Shared ESLint preset (ESLint 9/10 flat config).
 * Enforces package-boundary rules only; formatting is delegated to Prettier
 * and full type safety to `tsc --noEmit` via Turborepo's check-types task.
 *
 * Boundary invariants (Phase 1):
 *  - apps/mcp and apps/worker never import apps/web or UI packages
 *  - packages/shared depends on no other internal package
 *  - packages/db, ai, sandbox, deploy, ui, observability never import apps or each other
 *  - apps/web may consume packages/*, but never apps/mcp or apps/worker internals
 *
 * Patterns include both package specifiers (`@getlayers/mcp`) and relative
 * path shapes (`**\/mcp/**`) because no-restricted-imports matches the source
 * text as written, not the resolved filesystem path.
 */
import tsParser from "@typescript-eslint/parser";

const ALL_SCOPED = [
  "@getlayers/web",
  "@getlayers/mcp",
  "@getlayers/worker",
  "@getlayers/db",
  "@getlayers/ai",
  "@getlayers/sandbox",
  "@getlayers/deploy",
  "@getlayers/connectors",
  "@getlayers/domains",
  "@getlayers/cloudflare",
  "@getlayers/ui",
  "@getlayers/observability",
  "@getlayers/config",
];

const DIR_GUARDS = ["apps", "web", "mcp", "worker", "packages", "db", "ai", "sandbox", "deploy", "connectors", "domains", "cloudflare", "ui", "observability", "config"].map((name) => `**/${name}/**`);

function restricted(patterns, message) {
  return [
    "error",
    {
      patterns: patterns.map((pattern) => ({ group: [pattern], message })),
    },
  ];
}

export default [
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/coverage/**", "**/.data/**", "**/next-env.d.ts", "**/playwright-report/**", "**/test-results/**"],
  },
  {
    files: ["**/*.{ts,tsx,mts,cts}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
    },
    rules: {},
  },
  {
    files: ["**/apps/mcp/**/*.{ts,tsx}", "**/apps/worker/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restricted(
        ["@getlayers/web", "@getlayers/ui", "**/web/**", "**/ui/**"],
        "Service apps must not import the web app or UI package. Share logic through packages/* instead.",
      ),
    },
  },
  {
    files: ["**/apps/web/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restricted(
        ["@getlayers/mcp", "@getlayers/worker", "**/mcp/**", "**/worker/**"],
        "apps/web must not import another app. Extract shared contracts to packages/*.",
      ),
    },
  },
  {
    files: ["**/packages/shared/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restricted([...ALL_SCOPED, ...DIR_GUARDS], "packages/shared must not depend on any other internal package or app."),
    },
  },
  {
    files: ["**/packages/db/**/*.{ts,tsx}", "**/packages/ai/**/*.{ts,tsx}", "**/packages/sandbox/**/*.{ts,tsx}", "**/packages/deploy/**/*.{ts,tsx}", "**/packages/connectors/**/*.{ts,tsx}", "**/packages/domains/**/*.{ts,tsx}", "**/packages/cloudflare/**/*.{ts,tsx}", "**/packages/ui/**/*.{ts,tsx}", "**/packages/observability/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restricted(
        ALL_SCOPED.filter((name) => name !== "@getlayers/shared").concat(DIR_GUARDS),
        "Library packages may only import @getlayers/shared (and their declared package dependencies).",
      ),
    },
  },
  {
    files: ["**/packages/config/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restricted(
        ALL_SCOPED.filter((name) => name !== "@getlayers/shared").concat(DIR_GUARDS),
        "packages/config may only depend on @getlayers/shared.",
      ),
    },
  },
];
