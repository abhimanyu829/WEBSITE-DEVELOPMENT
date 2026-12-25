import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const webSrc = fileURLToPath(new URL("./src", import.meta.url));
const packagesDir = fileURLToPath(new URL("../../packages", import.meta.url));

const packageAliases = readdirSync(packagesDir).flatMap((dir) => {
  const pkgPath = join(packagesDir, dir, "package.json");
  const entry = join(packagesDir, dir, "src", "index.ts");
  if (!existsSync(pkgPath) || !existsSync(entry)) return [];
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
  if (!pkg.name) return [];
  return [{ find: new RegExp(`^${pkg.name.replace("/", "\\/")}$`), replacement: entry }];
});

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: join(webSrc, "$1") },
      ...packageAliases,
    ],
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "../../tests/security/**/*.spec.ts", "../../tests/e2e/workflows/**/*.spec.ts"],
    exclude: ["e2e/**", "node_modules/**", ".next/**"],
    // Generous timeouts keep the full security/workflow suite stable when many
    // fixture-backed files share limited CI CPU.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
