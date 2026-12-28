import { AppError } from "@getlayers/shared";

const SHELL_METACHARACTERS = /[;&|`$><\n\r(){}[\]\\*?~#]/;
const ALLOWED: Array<{ program: string; subcommands: string[] }> = [
  { program: "npm", subcommands: ["run", "test"] },
  { program: "pnpm", subcommands: ["run", "test", "build", "lint", "typecheck", "check-types"] },
  { program: "yarn", subcommands: ["run", "test", "build", "lint", "typecheck"] },
  { program: "node", subcommands: ["--test"] },
];
const BLOCKED_NODE_FLAGS = /^(?:-e|--eval|-p|--print|-c|--check|--import|--loader|--experimental-loader|--require|-r)(?:=|$)/i;

/**
 * Parses a command that an AI tool wants to run inside a sandbox. Arbitrary
 * shell is forbidden: no metacharacters, no shell wrappers, only allowlisted
 * package-manager commands with safe arguments.
 */
export function parseAllowedCommand(command: string): string[] {
  if (typeof command !== "string" || command.trim().length === 0 || command.length > 500) {
    throw new AppError("VALIDATION_ERROR", "Command is empty or too long.", 400);
  }
  if (SHELL_METACHARACTERS.test(command)) {
    throw new AppError("FORBIDDEN", "Shell metacharacters are not allowed in sandbox commands.", 403);
  }
  const argv = command.trim().split(/\s+/);
  const program = argv[0] ?? "";
  const rule = ALLOWED.find((item) => item.program === program);
  if (!rule) throw new AppError("FORBIDDEN", `Command "${program}" is not in the sandbox allowlist.`, 403);
  const sub = argv[1] ?? "";
  if (!rule.subcommands.includes(sub)) throw new AppError("FORBIDDEN", `"${program} ${sub}" is not allowlisted.`, 403);
  if ((program === "npm" || program === "pnpm" || program === "yarn") && sub === "run") {
    const script = argv[2] ?? "";
    if (!["build", "dev", "start", "lint", "test", "typecheck", "check-types"].includes(script)) {
      throw new AppError("FORBIDDEN", `${program} script "${script}" is not allowlisted in the sandbox.`, 403);
    }
  }
  if (program === "node") {
    if (sub !== "--test") throw new AppError("FORBIDDEN", "Only node --test is allowlisted for node.", 403);
    if (argv.slice(2).some((arg) => BLOCKED_NODE_FLAGS.test(arg) || arg.startsWith("-"))) {
      throw new AppError("FORBIDDEN", "Inline node evaluation/require/import flags are not allowed.", 403);
    }
  }
  for (const arg of argv.slice(1)) {
    if (arg.startsWith("/") || arg.includes("..") || /^[a-zA-Z]:/.test(arg) || /["'`*?~#]/.test(arg)) {
      throw new AppError("FORBIDDEN", "Unsafe arguments are not allowed in sandbox commands.", 403);
    }
  }
  return argv;
}

export function isCommandAllowed(command: string): boolean {
  try {
    parseAllowedCommand(command);
    return true;
  } catch {
    return false;
  }
}
