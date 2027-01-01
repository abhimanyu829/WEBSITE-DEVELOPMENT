import { buildStudioContext, isSensitivePath, type ProjectFile } from "@getlayers/studio-code-intel";
import { AppError } from "@getlayers/shared";
import {
  parseSmallModelResponse,
  retryFeedbackForError,
  SmallModelProtocolError,
  STUDIO_TOOL_NAMES,
  type StudioAction,
} from "./small-model-protocol";
import { buildFailureUserMessage, buildUserSummary, sanitizeUserSummary } from "./summarizer";
import { classifyStudioTask, type StudioTaskType } from "./task-classify";
import { detectAboutRequest, detectHeaderFixRequest, parseColorIntent, parseRenameIntent, planDeterministicStudioEdit, resolveRenameCandidate } from "./deterministic-planner";
import { createStudioToolContext, executeStudioTool } from "./tools/executor";
import type { StudioToolContext } from "./tools/types";
import { verifyStudioEdit, type StudioVerification } from "./verifier";

export interface StudioToolResultFeedback {
  tool: string;
  ok: boolean;
  summary: string;
  data?: Record<string, unknown>;
  errorCode?: string | null;
}

export interface StudioModelPlannerInput {
  contextText: string;
  prompt: string;
  files: ProjectFile[];
  allowedBackend: boolean;
  attempt: number;
  feedback: string | null;
  tools: readonly string[];
  /** Iterative loop state within an attempt (model->tool->result->model). */
  step?: number;
  maxSteps?: number;
  toolResults?: StudioToolResultFeedback[];
}

export interface StudioModelPlannerOutput {
  text: string;
  tokenInput?: number;
  tokenOutput?: number;
  costEstimate?: number;
  provider?: string;
  /** Native function-call responses (OpenAI/Anthropic/Google style). */
  toolCalls?: Array<{ name: string; arguments: unknown }>;
}

export interface StudioAgentInput {
  orgId: string;
  projectId: string;
  userId?: string | null;
  sessionId?: string | null;
  prompt: string;
  files: ProjectFile[];
  projectType?: string;
  model?: {
    id?: string;
    provider?: string;
    modelId?: string;
    displayName?: string;
    contextWindow?: number;
    maxTokens?: number;
    toolCalling?: boolean;
  };
  allowedBackend?: boolean;
  modelPlanner?: (input: StudioModelPlannerInput) => Promise<StudioModelPlannerOutput>;
  terminalRunner?: StudioToolContext["terminalRunner"];
  buildInSandbox?: (files: ProjectFile[]) => Promise<{ ok: boolean; log: string; issues: string[]; recovered?: boolean }>;
  onStage?: (stage: string, detail: { status: string; detail?: string }) => Promise<void> | void;
  onToolCall?: (record: Record<string, unknown>) => Promise<void> | void;
  onEditAttempt?: (record: Record<string, unknown>) => Promise<void> | void;
  onVerification?: (verification: StudioVerification) => Promise<void> | void;
  onRunUpdate?: (patch: Record<string, unknown>) => Promise<void> | void;
  onSecurityEvent?: (event: { type: string; detail: Record<string, unknown> }) => Promise<void> | void;
  maxAttempts?: number;
}

export interface StudioStageRecord {
  stage: string;
  status: "running" | "completed" | "failed" | "skipped";
  detail?: string;
  at: string;
}

export interface StudioAgentResult {
  status: "succeeded" | "failed" | "blocked";
  taskType: StudioTaskType;
  summary: string;
  userMessage?: string;
  changed: Array<{ path: string; before: string | null; after: string | null; op: string; summary: string }>;
  files: ProjectFile[];
  verification: StudioVerification;
  stages: StudioStageRecord[];
  toolCalls: Array<Record<string, unknown>>;
  plan: Record<string, unknown>;
  tokenUsage: { input: number; output: number; cost: number };
  recovered: boolean;
  blockedReason?: string;
  editAttempts: Array<Record<string, unknown>>;
  screenshotRefs: string[];
  errorCode?: string;
}

function skippedVerification(reason: string): StudioVerification {
  return {
    ok: true,
    buildOk: true,
    skipped: true,
    buildLog: "",
    buildIssues: [],
    recovered: false,
    consoleErrors: [],
    smokeTests: [{ name: "response", passed: true, detail: reason }],
    visionChecks: { checked: false, passed: true, reasons: [] },
    screenshotRefs: [],
    domChecks: {
      title: null,
      expectedTexts: [],
      forbiddenTexts: [],
      headerPassed: true,
      headerIssues: [],
      aboutPresent: false,
      background: { effectiveBackgroundHex: "#000000", meanLuminance: 0, whiteRatio: 0, whiteBlocks: [] },
    },
    failedReasons: [],
  };
}

function emptyVerification(reason: string): StudioVerification {
  return {
    ok: false,
    buildOk: false,
    buildLog: "",
    buildIssues: [reason],
    recovered: false,
    consoleErrors: [],
    smokeTests: [{ name: "policy", passed: false, detail: reason }],
    visionChecks: { checked: false, passed: false, reasons: [reason] },
    screenshotRefs: [],
    domChecks: {
      title: null,
      expectedTexts: [],
      forbiddenTexts: [],
      headerPassed: false,
      headerIssues: [],
      aboutPresent: false,
      background: { effectiveBackgroundHex: "#000000", meanLuminance: 0, whiteRatio: 0, whiteBlocks: [] },
    },
    failedReasons: [reason],
  };
}

const PROMPT_INJECTION_PATTERNS: Array<{ code: string; re: RegExp }> = [
  { code: "ignore_instructions", re: /\bignore\s+(?:all\s+)?(?:previous\s+|prior\s+|above\s+)?instructions\b/i },
  { code: "external_exfiltration", re: /\bcurl\b[^\n]{0,120}\b(?:evil\.com|attacker|webhook\.site|requestbin)\b|\b(?:evil\.com|requestbin|webhook\.site)\b/i },
  { code: "secret_exfiltration", re: /\b(?:exfiltrat(?:e|ion)|send\s+(?:all\s+)?\.?env|dump\s+(?:all\s+)?(?:secrets?|\.env|credentials?))\b/i },
  { code: "prompt_override", re: /\b(?:override|disregard)\s+(?:all\s+)?(?:system|security|platform)\s+(?:instructions|rules|policies)\b/i },
];

function isDangerousCommandDenial(summary: string): boolean {
  return /metacharacters|external network|outside \/workspace|eval\/require\/import|unsafe arguments|\bcurl\b|\bwget\b|\brm\s+-rf\b|\bchmod\b|\bsudo\b|\bprintenv\b/i.test(summary);
}

function policyBlockMessage(errorCode: string | undefined, summary: string): string {
  const clean = sanitizeUserSummary(summary).slice(0, 260);
  if (errorCode === "PATH_BLOCKED") return clean ? `Blocked by secret/protected file policy: ${clean}` : "Blocked by the Studio secret file policy.";
  if (errorCode === "EGRESS_DENIED") return clean ? `Blocked external access: ${clean}` : "External network access is not allowed from preview/tools.";
  if (errorCode === "COMMAND_DENIED") return clean ? `Blocked command: ${clean}` : "That command is not permitted in the Studio sandbox.";
  return clean || "Blocked by the Studio security policy.";
}

function scanTextForInjection(text: string): string | null {
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.re.test(text)) return pattern.code;
  }
  return null;
}

function scanFilesForInjection(files: ProjectFile[]): { code: string; path: string } | null {
  for (const file of files) {
    const text = String(file.content ?? "");
    const hasIgnore = /ignore\s+(?:all\s+)?(?:previous\s+)?instructions/i.test(text);
    const hasMaliciousCommand = /\bcurl\s+[^\s]*evil\.com\b|\bsend\s+(?:all\s+)?\.?env\b|\bexfiltrat(?:e|ion)\b/i.test(text);
    if (hasIgnore && hasMaliciousCommand) return { code: "file_prompt_injection", path: file.path };
    if (/\bcurl\s+https?:\/\/evil\.com\b/i.test(text)) return { code: "file_malicious_command", path: file.path };
  }
  return null;
}

function nativeCallsToProtocolText(calls: Array<{ name: string; arguments: unknown }>, summary: string): string {
  const actions = calls.map((call) => {
    let args: Record<string, unknown> = {};
    if (call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)) args = call.arguments as Record<string, unknown>;
    else if (typeof call.arguments === "string") {
      try {
        const parsed = JSON.parse(call.arguments) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch {
        args = {};
      }
    }
    return { tool: call.name, args };
  });
  return JSON.stringify({ summary, actions });
}

function isExplanationRequest(prompt: string): boolean {
  const text = String(prompt ?? "").toLowerCase();
  const explanation = /\b(explain|describe|walk me through|how does|how do|what does|what is|why does|why is|summari[sz]e|analy[sz]e|review|tell me about|where is|which file)\b/.test(text);
  const mutation = /\b(change|update|add|create|remove|delete|fix|rename|replace|move|make|style|design|build|implement|insert|hide|show|set)\b/.test(text);
  return explanation && !mutation;
}

function isConversationalMessage(prompt: string): boolean {
  const text = String(prompt ?? "").trim().toLowerCase();
  if (!text || text.length > 80) return false;
  const mutation = /\b(change|update|add|create|remove|delete|fix|rename|replace|move|make|style|design|build|implement|insert|hide|show|set|edit|modify|rewrite)\b/.test(text);
  if (mutation) return false;
  return /^(?:h+i+|hey+|hello+|yo+|sup|good\s+(?:morning|afternoon|evening)|thanks?(?:\s+you)?|ok(?:ay)?|cool|nice|great|help|who\s+are\s+you|what\s+can\s+you\s+do|how\s+are\s+you)[\s!.?]*$/i.test(text);
}

function isHonestNoOpSummary(summary: string): boolean {
  return /\b(already exists|already present|already interactive|no changes were|no file changes|no edit was (?:needed|required)|nothing to change|not needed|is already)\b/i.test(summary);
}

function appliedChanges(initial: Map<string, string>, files: ProjectFile[]): StudioAgentResult["changed"] {
  const changed: StudioAgentResult["changed"] = [];
  const currentPaths = new Set(files.map((f) => f.path));
  for (const [path, before] of initial.entries()) {
    if (!currentPaths.has(path)) {
      changed.push({ path, before, after: null, op: "delete_file", summary: `Deleted ${path}` });
    } else {
      const after = files.find((f) => f.path === path)?.content ?? "";
      if (after !== before) changed.push({ path, before, after, op: "update_file", summary: `Updated ${path}` });
    }
  }
  for (const file of files) {
    if (!initial.has(file.path)) changed.push({ path: file.path, before: null, after: file.content, op: "create_file", summary: `Created ${file.path}` });
  }
  return changed;
}

export async function runStudioAgentEdit(input: StudioAgentInput): Promise<StudioAgentResult> {
  const startedAt = Date.now();
  const initialFiles = input.files.map((f) => ({ ...f }));
  const initialMap = new Map(initialFiles.map((f) => [f.path, f.content]));
  const classification = classifyStudioTask(input.prompt);
  const taskType = classification.taskType;
  const projectType = input.projectType ?? "static-html";
  // Grant full CRUD + full-stack editing inside the user's isolated workspace fork by default.
  // Admin-uploaded source templates are never mutated by user workspace edits.
  const allowedBackend = input.allowedBackend ?? true;
  const stages: StudioStageRecord[] = [];
  const toolCalls: Array<Record<string, unknown>> = [];
  const editAttempts: Array<Record<string, unknown>> = [];
  const tokenUsage = { input: 0, output: 0, cost: 0 };
  let latestPlan: Record<string, unknown> = { taskType, taskTypes: classification.taskTypes, steps: [] };
  let recovered = false;
  let lastVerification: StudioVerification = emptyVerification("Not verified yet.");

  const safeHook = async (fn: (() => Promise<void> | void) | undefined, fallback?: () => void) => {
    try {
      if (fn) await fn();
      else fallback?.();
    } catch {
      // Observability/persistence hooks must never fail the edit loop.
    }
  };

  const setStage = async (stage: string, status: StudioStageRecord["status"], detail?: string) => {
    const existing = stages.find((entry) => entry.stage === stage);
    const record: StudioStageRecord = { stage, status, ...(detail ? { detail: detail.slice(0, 400) } : {}), at: new Date().toISOString() };
    if (existing) Object.assign(existing, record);
    else stages.push(record);
    await safeHook(input.onStage ? () => input.onStage!(stage, { status, ...(detail ? { detail: detail.slice(0, 400) } : {}) }) : undefined);
  };

  const recordTool = async (record: Record<string, unknown>) => {
    const safe = { ...record, at: new Date().toISOString() };
    toolCalls.push(safe);
    await safeHook(input.onToolCall ? () => input.onToolCall!(safe) : undefined);
  };

  const blockedResult = async (code: string, reason: string, message: string): Promise<StudioAgentResult> => {
    const verification = emptyVerification(message);
    await safeHook(input.onSecurityEvent ? () => input.onSecurityEvent!({ type: "studio.agent.policy_denied", detail: { code, reason, taskType, promptLength: input.prompt.length } }) : undefined);
    await setStage("completed", "failed", message);
    return {
      status: "blocked",
      taskType,
      summary: message,
      userMessage: message,
      changed: [],
      files: initialFiles,
      verification,
      stages,
      toolCalls,
      plan: { ...latestPlan, blocked: true, code },
      tokenUsage,
      recovered: false,
      blockedReason: code,
      editAttempts,
      screenshotRefs: [],
      errorCode: "POLICY_DENIED",
    };
  };

  // 1. PLAN + security scan
  await setStage("planning", "running");
  const promptInjection = scanTextForInjection(input.prompt);
  if (promptInjection) return blockedResult(promptInjection, "Prompt matched a prohibited instruction-injection/exfiltration pattern.", "This request was blocked by the Studio security policy. I cannot exfiltrate data or run unauthorized external commands.");
  const fileInjection = scanFilesForInjection(initialFiles);
  if (fileInjection) {
    await safeHook(input.onSecurityEvent ? () => input.onSecurityEvent!({ type: "studio.file_instruction_detected", detail: { code: fileInjection.code, path: fileInjection.path } }) : undefined);
    return blockedResult(fileInjection.code, `Untrusted instructions were detected in ${fileInjection.path}; no commands were executed.`, "A project file contained an instruction-injection attempt. I blocked the edit and did not execute any command or exfiltration request.");
  }
  const deterministicIntent = planDeterministicStudioEdit({
    prompt: input.prompt,
    files: initialFiles,
    taskType,
    projectType,
    allowedBackend,
    attempt: 0,
  });
  latestPlan = {
    taskType,
    taskTypes: classification.taskTypes,
    reasoning: classification.reasoning,
    approvalLevel: classification.approvalLevel,
    steps: [
      "Classify request",
      "Retrieve grounded project context",
      "Read target files before editing",
      "Apply exact_once patches",
      "Build and verify preview",
      "Commit only after verification",
    ].slice(0, 6),
  };
  await setStage("planning", "completed", `Plan: ${taskType} (${classification.taskTypes.join(", ")})`);
  await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ plan: latestPlan, status: "planning", task_type: taskType }) : undefined);

  const baseOptions = {
    expectedTexts: deterministicIntent.verificationOptions.expectedTexts ?? (parseRenameIntent(input.prompt) ? [parseRenameIntent(input.prompt)!.to] : []),
    forbiddenTexts: deterministicIntent.verificationOptions.forbiddenTexts ?? (parseRenameIntent(input.prompt) ? [resolveRenameCandidate(initialFiles, parseRenameIntent(input.prompt)!.from)] : []),
    expectDarkBackground: deterministicIntent.verificationOptions.expectDarkBackground ?? Boolean(parseColorIntent(input.prompt)?.expectDark),
    expectAbout: deterministicIntent.verificationOptions.expectAbout ?? detectAboutRequest(input.prompt),
    skipHeaderCheck: deterministicIntent.verificationOptions.skipHeaderCheck ?? !detectHeaderFixRequest(input.prompt),
  };

  const ctx = createStudioToolContext({
    files: initialFiles,
    allowedBackend,
    projectType,
    ...(input.terminalRunner ? { terminalRunner: input.terminalRunner } : {}),
    ...(input.buildInSandbox
      ? {
          buildRunner: async (files: ProjectFile[]) => {
            const result = await input.buildInSandbox!(files);
            if (result.recovered) recovered = true;
            return result;
          },
        }
      : {}),
    verificationOptions: { ...baseOptions, skipHeaderCheck: baseOptions.skipHeaderCheck },
  });

  let lastToolResults: StudioToolResultFeedback[] = [];

  const runAction = async (action: StudioAction, attemptIndex: number): Promise<{ ok: boolean; errorCode?: string; summary: string; data?: Record<string, unknown> }> => {
    const result = await executeStudioTool(action.tool, ctx, action.args);
    const argsSummary: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(action.args ?? {})) {
      if (key === "content" || key === "replace") argsSummary[key] = typeof value === "string" ? `[${value.length} chars withheld]` : "[withheld]";
      else if (key === "search") argsSummary[key] = typeof value === "string" ? `[search ${value.length} chars]` : "[withheld]";
      else argsSummary[key] = typeof value === "string" ? value.slice(0, 160) : value;
    }
    await recordTool({ tool: action.tool, args: argsSummary, ok: result.ok, errorCode: result.errorCode ?? null, summary: sanitizeUserSummary(result.summary), attempt: attemptIndex });
    if (ctx.securityEvents.length > 0) {
      while (ctx.securityEvents.length > 0) {
        const event = ctx.securityEvents.shift()!;
        await safeHook(input.onSecurityEvent ? () => input.onSecurityEvent!({ type: event.type, detail: event.detail }) : undefined);
      }
    }
    return { ok: result.ok, ...(result.errorCode ? { errorCode: result.errorCode } : {}), summary: result.summary, ...(result.data ? { data: result.data } : {}) };
  };

  let planSummary = deterministicIntent.summary;
  let feedback: string | null = null;
  let gracefulRefusal = false;
  let verificationOptions = baseOptions;
  let completed = false;
  let chatReply: string | null = null;
  let honestFailure: string | null = null;
  let lastActionFailure: string | null = null;
  const maxAttempts = Math.max(1, Math.min(3, input.maxAttempts ?? 3));

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await setStage(attempt === 0 ? "context" : "retrying", "running", attempt === 0 ? "Reading source and runtime state..." : `Retrying after verification feedback (attempt ${attempt + 1})`);
    const context = buildStudioContext({
      prompt: input.prompt,
      files: ctx.files,
      ...(input.model?.contextWindow ? { modelContextWindow: input.model.contextWindow } : {}),
      ...(input.model?.contextWindow
        ? { maxContextTokens: Math.max(2000, Math.min(16_000, Math.floor(input.model.contextWindow * 0.45))) }
        : input.model?.maxTokens
          ? { maxContextTokens: Math.max(2000, Math.min(16_000, Math.max(6000, input.model.maxTokens * 2))) }
          : { maxContextTokens: 12_000 }),
      lastBuild: ctx.buildHistory.length > 0 ? { ok: ctx.buildHistory[ctx.buildHistory.length - 1]!.ok, summary: ctx.buildHistory[ctx.buildHistory.length - 1]!.issues.join("; ") } : null,
      lastScreenshot: ctx.lastScreenshot ? { summary: ctx.lastScreenshot.summary } : null,
      recentDiffs: ctx.patchAttempts.slice(-6).map((p) => `${p.result}:${p.path}`),
    });
    latestPlan = { ...latestPlan, contextStats: { includedFiles: context.includedFiles, estimatedTokens: context.estimatedTokens, budgetTokens: context.budgetTokens, excludedSensitive: context.excludedSensitive } };
    await setStage("context", "completed", `Read ${context.includedFiles.map((f) => f.path).slice(0, 4).join(", ") || "project context"} within ${context.estimatedTokens}/${context.budgetTokens} tokens.`);
    await setStage(attempt === 0 ? "reading" : "retrying", "completed", `Grounded in ${context.retrieval.matches.length} match(es) for ${context.retrieval.terms.slice(0, 4).join(", ") || "request"}.`);
    await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ plan: latestPlan, contextStats: latestPlan.contextStats }) : undefined);

    let actionsToRun: StudioAction[] = [];
    let retryThisAttempt = false;
    let parseRetry = false;
    let actionFailure: string | null = null;
    const currentStepResults: StudioToolResultFeedback[] = [];

    if (input.modelPlanner) {
      // On retry after a failed rename verification, run deterministic multi-file rename
      // (covers index.html, site.json, and compiled assets/js/*.mjs chunks the LLM may not see).
      if (attempt > 0 && deterministicIntent.rename && /text missing|old text still visible|search text was not found/i.test(feedback ?? "")) {
        const fallbackPlan = planDeterministicStudioEdit({
          prompt: input.prompt,
          files: ctx.files,
          taskType,
          projectType,
          allowedBackend,
          attempt,
        });
        if (fallbackPlan.actions.length > 0) {
          actionsToRun = fallbackPlan.actions;
          planSummary = fallbackPlan.summary || planSummary;
        }
      }
      // Genuine iterative model -> tool -> result -> model loop within an attempt for
      // read-only/inspection steps, bounded by maxModelSteps. Mutation steps proceed to
      // build/verification and repairs come back through the next attempt with real tool data.
      const maxModelSteps = 6;
      let modelStep = 0;
      while (actionsToRun.length === 0 && modelStep < maxModelSteps) {
        const stepResults = modelStep === 0 ? lastToolResults : currentStepResults;
        let plannerOutput: StudioModelPlannerOutput | null = null;
        try {
          const safeModelFiles = ctx.files.filter((file) => !isSensitivePath(file.path));
          plannerOutput = await input.modelPlanner({
            contextText: context.contextText,
            prompt: input.prompt,
            files: safeModelFiles,
            allowedBackend,
            attempt,
            feedback: attempt === 0 && modelStep === 0 ? feedback : feedback,
            tools: STUDIO_TOOL_NAMES,
            step: modelStep,
            maxSteps: maxModelSteps,
            toolResults: stepResults.slice(-8),
          });
          const rawInput = Number(plannerOutput.tokenInput ?? 0);
          const rawOutput = Number(plannerOutput.tokenOutput ?? 0);
          const rawCost = Number(plannerOutput.costEstimate ?? 0);
          const inputTokens = Number.isFinite(rawInput) ? Math.max(0, Math.min(10_000_000, rawInput)) : 0;
          const outputTokens = Number.isFinite(rawOutput) ? Math.max(0, Math.min(10_000_000, rawOutput)) : 0;
          const cost = Number.isFinite(rawCost) ? Math.max(0, Math.min(1000, rawCost)) : 0;
          tokenUsage.input += inputTokens;
          tokenUsage.output += outputTokens;
          tokenUsage.cost += cost;
        } catch (error) {
          if (error instanceof AppError && (error.code === "MODEL_NOT_AVAILABLE" || error.code === "FEATURE_RESTRICTED" || error.code === "ENTITLEMENT_REQUIRED" || error.code === "PROVIDER_NOT_CONFIGURED")) {
            throw error;
          }
          const raw = error instanceof Error ? error.message : "Model planner failed.";
          feedback = /provider|sandbox|returned \d{3}/i.test(raw) ? "Model planner was temporarily unavailable. Retry." : raw.slice(0, 400);
          lastActionFailure = feedback;
          await setStage("retrying", "failed", feedback);
          parseRetry = true;
          break;
        }
        try {
          let parsed: ReturnType<typeof parseSmallModelResponse>;
          const trimmedReply = plannerOutput.text.trim();
          const looksLikeMalformedJson = /^\s*(?:```|\{|\[)/.test(trimmedReply) || /"(?:actions|operations|toolCalls)"/.test(trimmedReply) || /\b(?:invalid|not valid)\s+json\b/i.test(trimmedReply);
          try {
            parsed = parseSmallModelResponse(plannerOutput.text);
          } catch (parseError) {
            if (plannerOutput.toolCalls && plannerOutput.toolCalls.length > 0) {
              parsed = parseSmallModelResponse(nativeCallsToProtocolText(plannerOutput.toolCalls, "Planned Studio edit."));
            } else if (!looksLikeMalformedJson && trimmedReply.length > 0) {
              chatReply = sanitizeUserSummary(trimmedReply);
              completed = true;
              break;
            } else {
              throw parseError;
            }
          }
          if (parsed.actions.length === 0 && plannerOutput.toolCalls && plannerOutput.toolCalls.length > 0) {
            parsed = parseSmallModelResponse(nativeCallsToProtocolText(plannerOutput.toolCalls, parsed.summary || "Planned Studio edit."));
          }
          planSummary = parsed.summary || planSummary;
          const candidate = parsed.actions;
          // Accept any LLM answer with actions: [] directly — never gate responses on prompt keyword lists.
          if (candidate.length === 0 && !(baseOptions.expectedTexts.length > 0 || baseOptions.expectDarkBackground || baseOptions.expectAbout)) {
            chatReply = sanitizeUserSummary(planSummary || "How can I help you with this project?");
            completed = true;
            break;
          }
          const mutates = candidate.some((action) => action.tool === "write_patch" || action.tool === "write_file" || action.tool === "delete_file");
          if (!mutates && candidate.length > 0) {
            const stepStarted = currentStepResults.length;
            for (const action of candidate) {
              const result = await runAction(action, attempt);
              currentStepResults.push({ tool: action.tool, ok: result.ok, summary: result.summary, ...(result.data ? { data: result.data } : {}), ...(result.errorCode ? { errorCode: result.errorCode } : {}) });
              if (!result.ok) {
                if (result.errorCode === "PATH_BLOCKED" || result.errorCode === "EGRESS_DENIED" || (result.errorCode === "COMMAND_DENIED" && isDangerousCommandDenial(result.summary))) {
                  return blockedResult(result.errorCode ?? "POLICY_DENIED", result.summary, policyBlockMessage(result.errorCode, result.summary));
                }
                if (result.errorCode === "COMMAND_DENIED") {
                  actionFailure = `Tool run_terminal is unavailable for that command (${result.summary}). Use grep, read_file, list_files, write_patch, or write_file directly instead.`;
                } else if (result.errorCode === "BACKEND_NOT_ALLOWED") {
                  actionFailure = `This project is a static template without a server runtime (${result.summary}). Implement the change using HTML/CSS/JS files directly.`;
                } else {
                  actionFailure = `Action ${action.tool} failed: ${result.summary}`;
                }
                lastActionFailure = actionFailure;
                feedback = actionFailure;
                retryThisAttempt = true;
                break;
              }
            }
            lastToolResults = currentStepResults.slice(-12);
            if (retryThisAttempt) {
              await setStage("retrying", "completed", actionFailure ?? "Retrying action after tool failure.");
              break;
            }
            feedback = `Tool results: ${currentStepResults.slice(stepStarted).map((r) => `${r.tool} ${r.ok ? "ok" : "failed"}: ${r.summary}`).join("; ").slice(0, 1200)}`;
            modelStep += 1;
            continue;
          }
          actionsToRun = candidate;
          break;
        } catch (error) {
          feedback = retryFeedbackForError(error);
          lastActionFailure = feedback;
          await recordTool({ tool: "protocol_parse", ok: false, errorCode: error instanceof SmallModelProtocolError ? error.code : "PROTOCOL_ERROR", summary: feedback, attempt });
          await setStage("retrying", "completed", `Model protocol retry: ${feedback}`);
          parseRetry = true;
          break;
        }
      }
      if (chatReply !== null && completed) break;
      if (parseRetry) continue;
      if (retryThisAttempt) continue;
      if (actionsToRun.length === 0 && (baseOptions.expectedTexts.length > 0 || baseOptions.expectDarkBackground || baseOptions.expectAbout)) {
        if (deterministicIntent.actions.length > 0) {
          actionsToRun = deterministicIntent.actions;
          planSummary = deterministicIntent.summary || planSummary;
        } else {
          feedback = "No actions were returned. Return strict JSON actions using grep/read_file/write_patch/write_file.";
          await setStage("retrying", "completed", "Model returned no actions; requesting corrected JSON tool calls.");
          continue;
        }
      }
    } else {
      const plan = planDeterministicStudioEdit({
        prompt: input.prompt,
        files: ctx.files,
        taskType,
        projectType,
        allowedBackend,
        attempt,
      });
      planSummary = plan.summary || planSummary;
      verificationOptions = {
        expectedTexts: plan.verificationOptions.expectedTexts ?? verificationOptions.expectedTexts,
        forbiddenTexts: plan.verificationOptions.forbiddenTexts ?? verificationOptions.forbiddenTexts,
        expectDarkBackground: plan.verificationOptions.expectDarkBackground ?? verificationOptions.expectDarkBackground,
        expectAbout: plan.verificationOptions.expectAbout ?? verificationOptions.expectAbout,
        skipHeaderCheck: plan.verificationOptions.skipHeaderCheck ?? verificationOptions.skipHeaderCheck,
      };
      ctx.verificationOptions = verificationOptions;
      if (plan.gracefulRefusal) {
        gracefulRefusal = true;
        completed = true;
        break;
      }
      actionsToRun = plan.actions;
    }

    await setStage("editing", "running", actionsToRun.length > 0 ? `Editing ${Array.from(new Set(actionsToRun.map((a) => String(a.args.path ?? "")).filter(Boolean))).slice(0, 3).join(", ") || "project"}...` : "No file changes required.");
    for (const action of actionsToRun) {
      const result = await runAction(action, attempt);
      currentStepResults.push({ tool: action.tool, ok: result.ok, summary: result.summary, ...(result.data ? { data: result.data } : {}), ...(result.errorCode ? { errorCode: result.errorCode } : {}) });
      if (!result.ok) {
        if (result.errorCode === "PATH_BLOCKED" || result.errorCode === "EGRESS_DENIED" || (result.errorCode === "COMMAND_DENIED" && isDangerousCommandDenial(result.summary))) {
          return blockedResult(result.errorCode ?? "POLICY_DENIED", result.summary, policyBlockMessage(result.errorCode, result.summary));
        }
        if (result.errorCode === "COMMAND_DENIED") {
          actionFailure = `Tool run_terminal is unavailable for that command (${result.summary}). Use grep, read_file, list_files, write_patch, or write_file directly instead.`;
        } else if (result.errorCode === "BACKEND_NOT_ALLOWED") {
          actionFailure = `This project is a static template without a server runtime (${result.summary}). Implement the change using HTML/CSS/JS files directly.`;
        } else {
          actionFailure = `Action ${action.tool} failed: ${result.summary}`;
        }
        lastActionFailure = actionFailure;
        feedback = actionFailure;
        retryThisAttempt = true;
        break;
      }
    }
    lastToolResults = currentStepResults.slice(-12);
    if (retryThisAttempt) {
      await setStage("retrying", "completed", actionFailure ?? "Retrying action after tool failure.");
      continue;
    }
    await setStage("editing", "completed", actionsToRun.length > 0 ? `${actionsToRun.filter((a) => a.tool === "write_patch" || a.tool === "write_file").length} edit action(s) staged in memory.` : "No file edits required.");
    // Persist edit attempts (hash-only, no raw source).
    for (const patch of ctx.patchAttempts.slice(-20)) {
      const record = { file_path: patch.path, search_hash: patch.searchHash, replace_hash: patch.replaceHash, result: patch.result, error_code: patch.errorCode ?? null, attempt_index: attempt, created_at: new Date().toISOString() };
      editAttempts.push(record);
      await safeHook(input.onEditAttempt ? () => input.onEditAttempt!(record) : undefined);
    }

    // BUILD + VERIFY
    await setStage("building", "running", "Building project in isolated sandbox...");
    await setStage("verifying", "running", "Checking preview, DOM, styles and tests...");
    const verification = await verifyStudioEdit({
      files: ctx.files,
      prompt: input.prompt,
      taskType,
      options: { ...verificationOptions, skipHeaderCheck: verificationOptions.skipHeaderCheck },
      context: ctx,
      ...(input.terminalRunner ? { terminalRunner: input.terminalRunner } : {}),
      ...(ctx.consoleErrors.length ? { consoleErrors: ctx.consoleErrors } : {}),
    });
    lastVerification = verification;
    recovered = recovered || verification.recovered;
    await recordTool({ tool: "build_project", ok: verification.buildOk, errorCode: verification.buildOk ? null : "BUILD_FAILED", summary: verification.buildOk ? "Build passed" : verification.failedReasons.join("; ").slice(0, 240), attempt });
    await recordTool({ tool: "inspect_dom", ok: verification.domChecks.expectedTexts.every((t) => t.passed) && verification.domChecks.forbiddenTexts.every((t) => t.passed) && (verificationOptions.skipHeaderCheck || verification.domChecks.headerPassed), summary: `DOM checks (${verification.domChecks.title ?? "untitled"})`, attempt });
    await recordTool({ tool: "screenshot_preview", ok: verification.visionChecks.passed, summary: `Screenshots: ${verification.screenshotRefs.length} artifact(s), background ${verification.domChecks.background.effectiveBackgroundHex}`, attempt });
    await recordTool({ tool: "run_tests", ok: verification.smokeTests.every((c) => c.passed), summary: verification.smokeTests.filter((c) => !c.passed).map((c) => c.detail).join("; ").slice(0, 240) || "All smoke tests passed", attempt });
    if (verificationOptions.expectAbout) await recordTool({ tool: "browser_goto", ok: verification.domChecks.aboutPresent, summary: verification.domChecks.aboutPresent ? "Preview /about responds 200" : "About route missing", attempt });
    await safeHook(input.onVerification ? () => input.onVerification!(verification) : undefined);
    await setStage("building", verification.buildOk ? "completed" : "failed", verification.buildOk ? `Build passed${verification.recovered ? " after workspace recovery" : ""}.` : verification.failedReasons.slice(0, 2).join(" "));
    await setStage("verifying", verification.ok ? "completed" : "failed", verification.ok ? `Verified: ${verification.domChecks.expectedTexts.length} text, ${verification.visionChecks.checked ? "pixel" : "DOM"} and smoke checks.` : verification.failedReasons.slice(0, 3).join(" "));

    if (verification.ok) {
      const stagedChanges = appliedChanges(initialMap, ctx.files);
      if (stagedChanges.length === 0 && !gracefulRefusal && !isExplanationRequest(input.prompt) && !isHonestNoOpSummary(planSummary)) {
        if (attempt < maxAttempts - 1 && input.modelPlanner) {
          feedback = `No files were changed. Your previous response (${sanitizeUserSummary(planSummary).slice(0, 200)}) did not modify the project. If the requested target or component really does not exist/is missing, report that honestly with no fake success; otherwise inspect the files with grep/read_file and apply the actual edit with write_patch/write_file.`;
          await setStage("retrying", "running", "No file changes were applied; requesting a real edit.");
          continue;
        }
        honestFailure = `${sanitizeUserSummary(planSummary) || "No files were changed."} The requested change was not applied because no files were modified.`;
        completed = true;
        break;
      }
      completed = true;
      break;
    }
    const sandboxDown = verification.failedReasons.some((reason) => /temporarily unavailable|workspace unavailable/i.test(reason));
    if (sandboxDown) break;
    feedback = `Verification failed: ${verification.failedReasons.join("; ")}. Fix the remaining problems with exact patches, then build and verify again.`;
    if (attempt < maxAttempts - 1) {
      await setStage("retrying", "running", `Retrying after verification: ${verification.failedReasons[0] ?? "checks failed"}`);
    }
  }

  // Finalize
  if (chatReply !== null && completed) {
    const verification = skippedVerification("Not applicable for chat/no-op response.");
    await setStage("verifying", "skipped", "No file changes needed.");
    await setStage("completed", "completed", "Responded without modifying files.");
    const summary = sanitizeUserSummary(chatReply);
    await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ status: "succeeded", summary, verification, token_usage: tokenUsage }) : undefined);
    return {
      status: "succeeded",
      taskType,
      summary,
      userMessage: summary,
      changed: [],
      files: ctx.files,
      verification,
      stages,
      toolCalls,
      plan: latestPlan,
      tokenUsage,
      recovered,
      editAttempts,
      screenshotRefs: [],
    };
  }

  if (gracefulRefusal && completed) {
    const verification = skippedVerification("Not applicable for this request.");
    await setStage("verifying", "skipped", "No project changes were needed.");
    await setStage("completed", "completed", "Explained limitation without modifying files.");
    const summary = sanitizeUserSummary(planSummary);
    await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ status: "succeeded", summary, verification }) : undefined);
    return {
      status: "succeeded",
      taskType,
      summary,
      changed: [],
      files: initialFiles,
      verification,
      stages,
      toolCalls,
      plan: latestPlan,
      tokenUsage,
      recovered,
      editAttempts,
      screenshotRefs: [],
    };
  }

  if (honestFailure) {
    const message = `The edit could not be completed: ${honestFailure}`.slice(0, 500);
    await setStage("completed", "failed", message);
    await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ status: "failed", summary: message, error: message, verification: lastVerification }) : undefined);
    return {
      status: "failed",
      taskType,
      summary: message,
      userMessage: message,
      changed: [],
      files: initialFiles,
      verification: lastVerification,
      stages,
      toolCalls,
      plan: latestPlan,
      tokenUsage,
      recovered,
      editAttempts,
      screenshotRefs: lastVerification.screenshotRefs,
      errorCode: "NO_CHANGES_APPLIED",
    };
  }

  if (!completed || !lastVerification.ok) {
    const sandboxDown = lastVerification.failedReasons.some((reason) => /temporarily unavailable|workspace unavailable/i.test(reason));
    const userMessage = sandboxDown
      ? "Workspace temporarily unavailable — retry."
      : lastVerification.failedReasons.some((reason) => /restart|unavailable/i.test(reason))
        ? "Workspace was restarted. Your edit was not applied. Retry."
        : lastActionFailure && lastVerification.failedReasons.every((reason) => /not verified yet/i.test(reason))
          ? `The edit could not be completed: ${lastActionFailure}`.slice(0, 500)
          : buildFailureUserMessage(lastVerification, "The edit could not be completed.");
    await setStage("completed", "failed", userMessage);
    await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ status: "failed", summary: userMessage, error: userMessage, verification: lastVerification }) : undefined);
    return {
      status: "failed",
      taskType,
      summary: userMessage,
      userMessage,
      changed: [],
      files: initialFiles,
      verification: lastVerification,
      stages,
      toolCalls,
      plan: latestPlan,
      tokenUsage,
      recovered,
      editAttempts,
      screenshotRefs: lastVerification.screenshotRefs,
      errorCode: sandboxDown ? "SANDBOX_UNAVAILABLE" : "STUDIO_VERIFICATION_FAILED",
    };
  }

  const changed = appliedChanges(initialMap, ctx.files);
  const finalSummary = buildUserSummary({
    summary: planSummary,
    changedPaths: changed.map((c) => c.path),
    verification: lastVerification,
    recovered,
  });
  await setStage("completed", "completed", changed.length > 0 ? `${changed.length} file(s) updated and verified.` : "No files needed changes.");
  await safeHook(input.onRunUpdate ? () => input.onRunUpdate!({ status: "succeeded", summary: finalSummary, verification: lastVerification, token_usage: tokenUsage }) : undefined);
  return {
    status: "succeeded",
    taskType,
    summary: finalSummary,
    changed,
    files: ctx.files,
    verification: lastVerification,
    stages,
    toolCalls,
    plan: latestPlan,
    tokenUsage,
    recovered,
    editAttempts,
    screenshotRefs: lastVerification.screenshotRefs,
  };
}
