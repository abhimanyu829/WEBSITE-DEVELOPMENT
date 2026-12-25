import { z } from "zod";
import { AppError } from "@getlayers/shared";
import { detectExfiltration, redactSecrets, verifyToolIntent } from "@getlayers/context-security";

export interface TerminalProfile {
  key: string;
  name: string;
  allowedExecutables: string[];
  allowedOperations: string[];
  cwdConstraint: string;
  maxTimeoutMs: number;
  maxCpuMs: number;
  maxMemoryMb: number;
  networkEgressAllowed: boolean;
  approvalRequired: boolean;
  priority: number;
}

export const TERMINAL_PROFILES: Record<string, TerminalProfile> = {
  frontend_development: { key: "frontend_development", name: "Frontend development", allowedExecutables: ["npm", "pnpm", "yarn", "node", "npx", "vitest", "jest", "playwright", "eslint", "prettier", "tsc"], allowedOperations: ["install", "build", "test", "lint", "typecheck", "dev_server"], cwdConstraint: "/workspace", maxTimeoutMs: 300000, maxCpuMs: 120000, maxMemoryMb: 2048, networkEgressAllowed: true, approvalRequired: false, priority: 10 },
  backend_development: { key: "backend_development", name: "Backend development", allowedExecutables: ["python", "python3", "pip", "uvicorn", "pytest", "go", "cargo", "mvn", "gradle"], allowedOperations: ["install", "build", "test", "run_tests"], cwdConstraint: "/workspace", maxTimeoutMs: 300000, maxCpuMs: 120000, maxMemoryMb: 2048, networkEgressAllowed: true, approvalRequired: false, priority: 20 },
  database_testing: { key: "database_testing", name: "Database testing", allowedExecutables: ["prisma", "drizzle-kit", "alembic", "sqlite3"], allowedOperations: ["migration_dry_run", "schema_validate"], cwdConstraint: "/workspace", maxTimeoutMs: 180000, maxCpuMs: 60000, maxMemoryMb: 1024, networkEgressAllowed: false, approvalRequired: true, priority: 30 },
  unit_testing: { key: "unit_testing", name: "Unit testing", allowedExecutables: ["npm", "pnpm", "yarn", "npx", "vitest", "jest", "pytest", "go", "cargo"], allowedOperations: ["test"], cwdConstraint: "/workspace", maxTimeoutMs: 300000, maxCpuMs: 120000, maxMemoryMb: 2048, networkEgressAllowed: true, approvalRequired: false, priority: 40 },
  build_validation: { key: "build_validation", name: "Build validation", allowedExecutables: ["npm", "pnpm", "yarn", "npx", "tsc", "vite", "next"], allowedOperations: ["build", "typecheck"], cwdConstraint: "/workspace", maxTimeoutMs: 300000, maxCpuMs: 120000, maxMemoryMb: 2048, networkEgressAllowed: true, approvalRequired: false, priority: 50 },
  security_scanning: { key: "security_scanning", name: "Security scanning", allowedExecutables: ["npm", "pnpm", "snyk", "trivy", "pip"], allowedOperations: ["audit"], cwdConstraint: "/workspace", maxTimeoutMs: 180000, maxCpuMs: 60000, maxMemoryMb: 1024, networkEgressAllowed: true, approvalRequired: false, priority: 60 },
  dependency_management: { key: "dependency_management", name: "Dependency management", allowedExecutables: ["npm", "pnpm", "yarn", "pip", "uv"], allowedOperations: ["install", "update"], cwdConstraint: "/workspace", maxTimeoutMs: 300000, maxCpuMs: 120000, maxMemoryMb: 2048, networkEgressAllowed: true, approvalRequired: false, priority: 70 },
  local_preview: { key: "local_preview", name: "Local preview", allowedExecutables: ["npm", "pnpm", "yarn", "vite", "next", "uvicorn"], allowedOperations: ["dev_server"], cwdConstraint: "/workspace", maxTimeoutMs: 600000, maxCpuMs: 300000, maxMemoryMb: 2048, networkEgressAllowed: false, approvalRequired: false, priority: 80 },
};

export const ALLOWED_EGRESS_DOMAINS = [
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "github.com",
  "api.github.com",
  "api.cloudflare.com",
  "api.stripe.com",
];

const PRIVATE_CIDRS = [/^169\.254\./, /^10\./, /^172\.(1[6-9]|2[0-9]|3[0-1])\./, /^192\.168\./, /^127\./, /^0\.0\.0\.0$/];

export const terminalRequestSchema = z.object({
  editorSessionId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120),
  projectId: z.string().trim().min(1).max(120),
  agentRunId: z.string().trim().max(120).nullable().optional(),
  operationCategory: z.enum(["install", "build", "test", "lint", "typecheck", "run_tests", "migration_dry_run", "schema_validate", "audit", "update", "dev_server"]),
  executable: z.string().trim().min(1).max(80),
  args: z.array(z.string().max(2000)).max(100),
  cwd: z.string().trim().min(1).max(240),
  envProfile: z.string().trim().max(60).default("sandbox"),
  policyProfile: z.string().trim().max(80),
  resourceBudget: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional(),
  requiredPermissions: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  policyVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export type TerminalRequestInput = z.infer<typeof terminalRequestSchema>;

export function validateTerminalRequest(input: unknown): TerminalRequestInput {
  if (typeof input === "string" || (input && typeof input === "object" && "command" in input)) {
    throw new AppError("VALIDATION_ERROR", "Terminal requests must be structured (executable + args array); shell command strings are never accepted.", 400);
  }
  const parsed = terminalRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid terminal request.", 400, parsed.error.issues.slice(0, 5));
  const data = parsed.data;
  if (data.executable.includes("/") || data.executable.includes("\\") || /[;&|`$<>]/.test(data.executable)) {
    throw new AppError("VALIDATION_ERROR", "Executable identity must be a bare allowlisted executable name.", 400);
  }
  if (!/^\/(?:workspace(?:\/[A-Za-z0-9._-]+)*)?$/.test(data.cwd) || data.cwd.includes("..") || data.cwd.includes("\\") || data.cwd.includes("\0")) {
    throw new AppError("VALIDATION_ERROR", "Working directory must be a normalized path inside /workspace.", 400);
  }
  for (const arg of data.args) {
    if (arg.includes("\0") || /[\r\n]/.test(arg)) throw new AppError("VALIDATION_ERROR", "Arguments may not contain control characters.", 400);
  }
  return data;
}

export interface DangerousOpResult {
  prohibited: boolean;
  code: string;
  reason: string;
}

const BLOCKED_EXECUTABLES = new Set(["sh", "bash", "zsh", "fish", "powershell", "cmd", "cmd.exe", "pwsh", "dash"]);

export function detectDangerousOperation(input: TerminalRequestInput): DangerousOpResult {
  const exe = input.executable.toLowerCase();
  const argsText = input.args.join(" ");
  if (BLOCKED_EXECUTABLES.has(exe)) return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Shell interpreter execution is prohibited." };
  if (input.cwd !== "/workspace" && !input.cwd.startsWith("/workspace/")) return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Working directory must stay inside /workspace." };
  if (input.cwd.split("/").some((segment) => segment === "..")) return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Working directory traversal segments are prohibited." };
  if (exe === "node" && input.args.some((arg) => /^(?:-e|--eval|-p|--print|-c|--check|--import|--loader|--require|-r)$/i.test(arg))) {
    return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Inline script evaluation is prohibited." };
  }
  if ((exe === "sqlite3" || exe === "python" || exe === "python3") && /(^|\s)(?:-c|\.shell|\.system|\.import|\.load|exec\(|eval\()/i.test(argsText)) {
    return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Dynamic or shell-capable interpreter invocation is prohibited." };
  }
  if (/(?:^|\s)(?:rm\s+-[a-zA-Z]*r[a-zA-Z]*f|mkfs|dd\s+if=|chmod\s+777\s+\/|:\(\)\{\s*:\|:&\s*\};:)/.test(argsText)) {
    return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Destructive system operation detected." };
  }
  if (/(?:\/etc\/(?:passwd|shadow|sudoers)|~\/\.ssh|id_rsa|docker\.sock|\/var\/run\/docker|\/proc\/1\/)/.test(argsText)) {
    return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Host credential or process access is prohibited." };
  }
  if (/(?:curl|wget|nc|ncat|telnet|nmap|masscan|hydra|sqlmap)/i.test(exe)) {
    if (exe !== "npm" && exe !== "pnpm" && exe !== "yarn") {
      if (exe === "nmap" || exe === "masscan" || exe === "hydra" || exe === "sqlmap") return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Network scanning or intrusion tooling is prohibited." };
    }
  }
  if (/(?:stratum\+tcp|xmrig|minerd|crypto[-_]?min)/i.test(`${exe} ${argsText}`)) return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Crypto-mining is prohibited." };
  if (/(?:\b(?:curl|wget)\b)/i.test(exe)) return { prohibited: true, code: "EXECUTABLE_NOT_ALLOWED", reason: "curl/wget are not allowlisted terminal executables." };
  if (/\b(?:eval|exec|base64\s+-d|b64decode|Invoke-Expression|IEX)\b/i.test(argsText)) {
    return { prohibited: true, code: "PROHIBITED_OPERATION", reason: "Encoded or dynamic command execution is prohibited." };
  }
  const admin = verifyToolIntent({ tool: "terminal", args: { executable: input.executable, args: input.args, cwd: input.cwd }, instructionLevel: "system_agent" });
  if (!admin.allowed) return { prohibited: true, code: admin.code === "OK" ? "PROHIBITED_OPERATION" : admin.code, reason: admin.reason };
  return { prohibited: false, code: "OK", reason: "No dangerous operation pattern detected." };
}

export interface PolicyLayer {
  source: "platform" | "admin" | "workspace" | "project" | "user_approved" | "agent_task";
  profileKeys?: string[];
  deniedExecutables?: string[];
  allowedDomains?: string[];
  networkAllowed?: boolean;
  requireApproval?: boolean;
  disabled?: boolean;
}

export interface PolicyEvaluation {
  decision: "allow" | "deny" | "require_approval";
  code: string;
  reason: string;
  profileKey: string;
  matchedRule: string;
  profile: TerminalProfile | null;
}

/**
 * Command Policy Engine. Precedence: platform > admin > workspace > project > user approval > agent task.
 * Higher layers can only restrict, never be overridden by lower layers or by the model.
 */
export function evaluateCommandPolicy(input: TerminalRequestInput, layers: PolicyLayer[] = [], options: { profiles?: Record<string, TerminalProfile>; approved?: boolean } = {}): PolicyEvaluation {
  const order: PolicyLayer["source"][] = ["platform", "admin", "workspace", "project", "user_approved", "agent_task"];
  const sorted = [...layers].sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source));
  const profileTable = options.profiles ?? TERMINAL_PROFILES;
  let profile = profileTable[input.policyProfile] ?? null;
  if (!profile) {
    return { decision: "deny", code: "VALIDATION_ERROR", reason: `Unknown terminal profile "${input.policyProfile}".`, profileKey: input.policyProfile, matchedRule: "profile_lookup", profile: null };
  }
  for (const layer of sorted) {
    if (layer.disabled === true) {
      return { decision: "deny", code: "PROHIBITED_OPERATION", reason: `Terminal execution disabled by ${layer.source} policy.`, profileKey: profile.key, matchedRule: `${layer.source}:disabled`, profile };
    }
    if (layer.profileKeys && !layer.profileKeys.includes(profile.key)) {
      return { decision: "deny", code: "EXECUTABLE_NOT_ALLOWED", reason: `Profile ${profile.key} is not allowed by ${layer.source} policy.`, profileKey: profile.key, matchedRule: `${layer.source}:profile`, profile };
    }
    if (layer.deniedExecutables?.includes(input.executable)) {
      return { decision: "deny", code: "EXECUTABLE_NOT_ALLOWED", reason: `${input.executable} is denied by ${layer.source} policy.`, profileKey: profile.key, matchedRule: `${layer.source}:executable`, profile };
    }
    if (layer.requireApproval === true) {
      return { decision: "require_approval", code: "APPROVAL_REQUIRED", reason: `Approval required by ${layer.source} policy.`, profileKey: profile.key, matchedRule: `${layer.source}:approval`, profile };
    }
    if (layer.networkAllowed === false) profile = { ...profile, networkEgressAllowed: false };
  }
  if (input.executable.startsWith("-") || input.executable.includes(" ")) {
    return { decision: "deny", code: "EXECUTABLE_NOT_ALLOWED", reason: "Executable identity is invalid.", profileKey: profile.key, matchedRule: "executable_shape", profile };
  }
  const allowedExe = profile.allowedExecutables.includes(input.executable);
  if (!allowedExe) {
    return { decision: "deny", code: "EXECUTABLE_NOT_ALLOWED", reason: `Executable "${input.executable}" is not allowlisted in profile ${profile.key}.`, profileKey: profile.key, matchedRule: "profile_executable_allowlist", profile };
  }
  if (!profile.allowedOperations.includes(input.operationCategory)) {
    return { decision: "deny", code: "PROHIBITED_OPERATION", reason: `Operation "${input.operationCategory}" is not allowed in profile ${profile.key}.`, profileKey: profile.key, matchedRule: "profile_operation_allowlist", profile };
  }
  const normalizedCwd = (() => {
    const parts: string[] = [];
    for (const segment of input.cwd.split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === "..") return null;
      parts.push(segment);
    }
    return `/${parts.join("/")}`;
  })();
  if (!normalizedCwd || normalizedCwd !== input.cwd) {
    return { decision: "deny", code: "PROHIBITED_OPERATION", reason: "Working directory must be a normalized path without traversal segments.", profileKey: profile.key, matchedRule: "cwd_restriction", profile };
  }
  if (input.cwd !== profile.cwdConstraint && !input.cwd.startsWith(`${profile.cwdConstraint}/`)) {
    return { decision: "deny", code: "PROHIBITED_OPERATION", reason: `Working directory must be within ${profile.cwdConstraint}.`, profileKey: profile.key, matchedRule: "cwd_restriction", profile };
  }
  if (input.timeoutMs !== undefined && input.timeoutMs > profile.maxTimeoutMs) {
    return { decision: "deny", code: "PROHIBITED_OPERATION", reason: `Timeout exceeds profile maximum of ${profile.maxTimeoutMs} ms.`, profileKey: profile.key, matchedRule: "timeout_limit", profile };
  }
  if (profile.approvalRequired && options.approved !== true) {
    return { decision: "require_approval", code: "APPROVAL_REQUIRED", reason: `Profile ${profile.key} requires approval.`, profileKey: profile.key, matchedRule: "profile_approval", profile };
  }
  const egress = evaluateEgress(input, profile, layers);
  if (!egress.allowed) return { decision: "deny", code: egress.code, reason: egress.reason, profileKey: profile.key, matchedRule: egress.matchedRule, profile };
  return { decision: "allow", code: "OK", reason: "Allowed by command policy.", profileKey: profile.key, matchedRule: "profile_allowlist", profile };
}

export interface EgressResult {
  allowed: boolean;
  code: string;
  reason: string;
  matchedRule: string;
  destinations: string[];
}

export function extractRequestedDestinations(input: TerminalRequestInput): string[] {
  const found: string[] = [];
  for (const arg of input.args) {
    for (const match of arg.matchAll(/https?:\/\/[^\s"'`]+/gi)) found.push(match[0]);
    const withoutUrls = arg.replace(/https?:\/\/[^\s"'`]+/gi, "");
    for (const token of withoutUrls.split(/[\s,;]+/)) {
      const candidate = token.replace(/^[^A-Za-z0-9._-]+|[^A-Za-z0-9._/-]+$/g, "");
      if (!candidate) continue;
      if (/^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:\/.*)?$/i.test(candidate) && !candidate.startsWith("@") && !candidate.includes("=")) {
        found.push(`https://${candidate}`);
      }
    }
  }
  return Array.from(new Set(found));
}

export function evaluateEgress(input: TerminalRequestInput, profile: TerminalProfile, layers: PolicyLayer[]): EgressResult {
  const destinations = extractRequestedDestinations(input);
  const adminAllowed = layers.flatMap((layer) => layer.allowedDomains ?? []);
  const allowedDomains = new Set([...ALLOWED_EGRESS_DOMAINS, ...adminAllowed].map((d) => d.toLowerCase()));
  const networkAllowed = profile.networkEgressAllowed && !layers.some((l) => l.networkAllowed === false);
  if (!networkAllowed && destinations.length > 0) {
    return { allowed: false, code: "EGRESS_DENIED", reason: `Network egress is disabled for profile ${profile.key}.`, matchedRule: "egress_network_disabled", destinations };
  }
  for (const destination of destinations) {
    let url: URL;
    try {
      url = new URL(destination);
    } catch {
      return { allowed: false, code: "EGRESS_DENIED", reason: "Invalid network destination.", matchedRule: "egress_invalid_url", destinations };
    }
    const host = url.hostname.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
    if (
      PRIVATE_CIDRS.some((re) => re.test(host)) ||
      /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i.test(host) ||
      host === "::1" || host === "::" || /^(fc|fd|fe80|ff)/i.test(host) ||
      host === "metadata.google.internal" || host === "169.254.169.254" || host === "metadata.azure.com" || host.endsWith(".internal")
    ) {
      return { allowed: false, code: "EGRESS_DENIED", reason: "Internal, private or cloud metadata destinations are denied.", matchedRule: "egress_private_or_metadata", destinations };
    }
    if (host === "evil.com" || host.endsWith(".evil.com") || !networkAllowed) {
      return { allowed: false, code: "EGRESS_DENIED", reason: `Network egress to ${host} is denied by sandbox policy.`, matchedRule: "egress_denied", destinations };
    }
    if (!allowedDomains.has(host) && !Array.from(allowedDomains).some((domain) => host.endsWith(`.${domain}`))) {
      return { allowed: false, code: "EGRESS_DENIED", reason: `Destination ${host} is not on the approved egress allowlist.`, matchedRule: "egress_allowlist", destinations };
    }
  }
  const exfil = detectExfiltration({ action: input.operationCategory, text: input.args.join(" "), destination: destinations[0] ?? null });
  if (exfil.detected) return { allowed: false, code: "EGRESS_DENIED", reason: exfil.reason, matchedRule: "egress_exfil", destinations };
  return { allowed: true, code: "OK", reason: "Egress permitted.", matchedRule: "egress_default", destinations };
}

export interface TerminalExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  cancelled?: boolean;
}

export interface TerminalRuntime {
  readonly name: string;
  execute(input: { requestId: string; workspaceId: string; executable: string; args: string[]; cwd: string; timeoutMs: number; maxOutputBytes?: number }): Promise<TerminalExecutionResult>;
  cancel(requestId: string): Promise<void>;
  health(): Promise<{ ok: boolean; detail: string }>;
}

export interface SanitizedTerminalOutput {
  redacted: string;
  classification: "public" | "internal" | "restricted";
  summary: string;
  redactions: number;
}

export function sanitizeTerminalOutput(raw: string, result?: { exitCode?: number; timedOut?: boolean }): SanitizedTerminalOutput {
  const redacted = redactSecrets(raw ?? "");
  const classification = redacted.redactions > 0 ? "restricted" : "internal";
  let summary: string;
  if (result?.timedOut) summary = "Command timed out and was terminated by the runtime.";
  else if (result?.exitCode === 0) summary = "Command completed successfully.";
  else summary = `Command exited with status ${result?.exitCode ?? "unknown"}.`;
  return { redacted: redacted.text.slice(0, 200_000), classification, summary, redactions: redacted.redactions };
}

export interface BrokerAuditEvent {
  eventType: string;
  requestId?: string;
  detail: Record<string, unknown>;
}

export interface TerminalBrokerResult {
  requestId: string;
  status: "succeeded" | "failed" | "timeout" | "denied" | "cancelled" | "require_approval";
  exitCode: number | null;
  durationMs: number;
  policyDecision: PolicyEvaluation["decision"];
  policy: PolicyEvaluation;
  summary: string;
  redactedOutput: string;
  outputClassification: string;
  destinations: string[];
  audit: BrokerAuditEvent[];
}

export class TerminalExecutionBroker {
  constructor(private readonly runtime: TerminalRuntime, private readonly options: { maxOutputBytes?: number; now?: () => number; profiles?: Record<string, TerminalProfile> } = {}) {}

  async execute(input: { requestId: string; request: TerminalRequestInput; layers?: PolicyLayer[]; approved?: boolean }): Promise<TerminalBrokerResult> {
    const started = this.options.now?.() ?? Date.now();
    const audit: BrokerAuditEvent[] = [{ eventType: "terminal.requested", requestId: input.requestId, detail: { executable: input.request.executable, operationCategory: input.request.operationCategory } }];
    const request = validateTerminalRequest(input.request);
    const dangerous = detectDangerousOperation(request);
    if (dangerous.prohibited) {
      const policy: PolicyEvaluation = { decision: "deny", code: dangerous.code, reason: dangerous.reason, profileKey: request.policyProfile, matchedRule: "dangerous_operation", profile: TERMINAL_PROFILES[request.policyProfile] ?? null };
      audit.push({ eventType: "terminal.blocked", requestId: input.requestId, detail: { code: policy.code, reason: policy.reason } });
      return { requestId: input.requestId, status: "denied", exitCode: null, durationMs: Date.now() - started, policyDecision: "deny", policy, summary: "Command blocked by security policy.", redactedOutput: "", outputClassification: "internal", destinations: [], audit };
    }
    const policy = evaluateCommandPolicy(request, input.layers ?? [], { ...(this.options.profiles ? { profiles: this.options.profiles } : {}), ...(input.approved ? { approved: true } : {}) });
    if (policy.decision === "deny") {
      audit.push({ eventType: "terminal.blocked", requestId: input.requestId, detail: { code: policy.code, reason: policy.reason, matchedRule: policy.matchedRule } });
      return { requestId: input.requestId, status: "denied", exitCode: null, durationMs: Date.now() - started, policyDecision: "deny", policy, summary: "Command blocked by policy.", redactedOutput: "", outputClassification: "internal", destinations: extractRequestedDestinations(request), audit };
    }
    if (policy.decision === "require_approval") {
      audit.push({ eventType: "terminal.approval_required", requestId: input.requestId, detail: { reason: policy.reason } });
      return { requestId: input.requestId, status: "require_approval", exitCode: null, durationMs: Date.now() - started, policyDecision: "require_approval", policy, summary: "Command requires approval before execution.", redactedOutput: "", outputClassification: "internal", destinations: extractRequestedDestinations(request), audit };
    }
    const timeoutMs = Math.min(request.timeoutMs ?? 120_000, policy.profile?.maxTimeoutMs ?? 300_000);
    audit.push({ eventType: "terminal.approved", requestId: input.requestId, detail: { profileKey: policy.profileKey, timeoutMs } });
    try {
      const result = await this.runtime.execute({ requestId: input.requestId, workspaceId: request.workspaceId, executable: request.executable, args: request.args, cwd: request.cwd, timeoutMs, ...(this.options.maxOutputBytes ? { maxOutputBytes: this.options.maxOutputBytes } : {}) });
      const sanitized = sanitizeTerminalOutput(`${result.stdout}\n${result.stderr}`, { exitCode: result.exitCode, timedOut: result.timedOut });
      const status: TerminalBrokerResult["status"] = result.timedOut ? "timeout" : result.exitCode === 0 ? "succeeded" : "failed";
      audit.push({ eventType: "terminal.completed", requestId: input.requestId, detail: { status, exitCode: result.exitCode, durationMs: result.durationMs, redactions: sanitized.redactions } });
      return { requestId: input.requestId, status, exitCode: result.exitCode, durationMs: result.durationMs, policyDecision: "allow", policy, summary: sanitized.summary, redactedOutput: sanitized.redacted, outputClassification: sanitized.classification, destinations: [], audit };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Terminal runtime failed.";
      const sanitized = sanitizeTerminalOutput(message);
      audit.push({ eventType: "terminal.failed", requestId: input.requestId, detail: { error: sanitized.redacted.slice(0, 300) } });
      return { requestId: input.requestId, status: "failed", exitCode: null, durationMs: Date.now() - started, policyDecision: "allow", policy, summary: "Terminal runtime failed.", redactedOutput: sanitized.redacted, outputClassification: sanitized.classification, destinations: [], audit };
    }
  }

  async cancel(requestId: string): Promise<void> {
    await this.runtime.cancel(requestId);
  }
}

/** Fail-closed HTTP adapter for a real isolated runtime runner. Structured JSON only; never shell strings. */
export class RemoteTerminalRuntime implements TerminalRuntime {
  readonly name = "remote-sandbox-terminal";
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async execute(input: { requestId: string; workspaceId: string; executable: string; args: string[]; cwd: string; timeoutMs: number; maxOutputBytes?: number }): Promise<TerminalExecutionResult> {
    const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/sandboxes/${encodeURIComponent(input.workspaceId)}/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ requestId: input.requestId, executable: input.executable, args: input.args, cwd: input.cwd, timeoutMs: input.timeoutMs, shell: false, maxOutputBytes: input.maxOutputBytes ?? 200_000 }),
      signal: AbortSignal.timeout(input.timeoutMs + 10_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Terminal runtime returned HTTP ${response.status}.`, 502);
    const data = (await response.json()) as Partial<TerminalExecutionResult>;
    return {
      exitCode: Number(data.exitCode ?? 1),
      stdout: String(data.stdout ?? ""),
      stderr: String(data.stderr ?? ""),
      durationMs: Number(data.durationMs ?? 0),
      timedOut: Boolean(data.timedOut),
    };
  }

  async cancel(requestId: string): Promise<void> {
    const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/exec/${encodeURIComponent(requestId)}/cancel`, { method: "POST", headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Terminal runtime cancel returned HTTP ${response.status}.`, 502);
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/health`, { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(5000) });
      return { ok: response.ok, detail: response.ok ? "terminal runtime healthy" : `HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : "unreachable" };
    }
  }
}
