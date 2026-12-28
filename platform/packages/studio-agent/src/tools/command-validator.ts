import { validateStaticArtifact } from "./local-static-validation";

export { validateStaticArtifact } from "./local-static-validation";

/**
 * Parses and validates a sandbox command against a strict allowlist.
 * No shell metacharacters, no host paths, no external egress (curl is
 * restricted to localhost/127.0.0.1 preview smoke checks only).
 */
export function parseStudioTerminalCommand(commandInput: string): string[] {
  const command = String(commandInput ?? "").trim();
  if (!command || command.length > 500) throw new Error("Command is empty or too long.");
  if (/[;&|`$><\n\r(){}[\]\\*?~#]/.test(command)) throw new Error("Shell metacharacters and glob/expansion characters are not allowed in sandbox commands.");
  const argv = command.split(/\s+/);
  const program = (argv[0] ?? "").toLowerCase();
  const sub = (argv[1] ?? "").toLowerCase();
  if (program === "curl") {
    if (argv.length !== 2) throw new Error("curl is only allowed for a single localhost preview URL.");
    const url = argv[1]!;
    // Restrict to the platform preview origin on port 3000; no userinfo, fragments or other local ports.
    if (!/^http:\/\/(?:localhost|127\.0\.0\.1):3000(?:\/[A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]*)*(?:\?[A-Za-z0-9_.=&-]*)?)?$/i.test(url)) {
      throw new Error("External network access is denied; curl is restricted to the localhost:3000 preview smoke check.");
    }
    return argv;
  }
  const allowed: Record<string, string[]> = {
    npm: ["run", "test"],
    pnpm: ["run", "test", "build", "lint", "typecheck", "check-types"],
    yarn: ["run", "test", "build", "lint", "typecheck"],
    node: ["--test"],
  };
  const rule = allowed[program];
  if (!rule) throw new Error(`Command "${program}" is not in the sandbox allowlist.`);
  if (!rule.includes(sub)) throw new Error(`"${program} ${sub}" is not allowlisted.`);
  if (["npm", "pnpm", "yarn"].includes(program) && sub === "run") {
    const script = (argv[2] ?? "").toLowerCase();
    if (!["build", "dev", "start", "lint", "test", "typecheck", "check-types"].includes(script)) {
      throw new Error(`Script "${script}" is not allowlisted.`);
    }
  }
  if (program === "node") {
    if (sub !== "--test") throw new Error("Only node --test is allowlisted for node.");
    if (argv.slice(2).some((arg) => /^(?:-e|--eval|-p|--print|-c|--check|--import|--loader|--experimental-loader|--require|-r)(?:=|$)/i.test(arg) || arg.startsWith("-"))) {
      throw new Error("Inline node eval/require/import flags are not allowed.");
    }
  }
  for (const arg of argv.slice(1)) {
    if (arg.startsWith("/") || arg.includes("..") || /^[a-zA-Z]:/.test(arg) || /["'`*?~#]/.test(arg)) {
      throw new Error("Unsafe arguments are not allowed in sandbox commands.");
    }
  }
  return argv;
}

export function isStudioTerminalCommandAllowed(command: string): boolean {
  try {
    parseStudioTerminalCommand(command);
    return true;
  } catch {
    return false;
  }
}

export function redactTerminalOutput(text: string, maxLength = 4000): string {
  return String(text ?? "")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*\S+/gi, "[REDACTED_SECRET]")
    .slice(0, maxLength);
}
