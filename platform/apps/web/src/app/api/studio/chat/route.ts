import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getStore, nowIso } from "@getlayers/db";
import { AppError, isAppError, validateProjectPath, type AiOperation, type AuthContext, type ChangedFileLike, type ChatMessageRow } from "@getlayers/shared";
import { isSensitivePath } from "@getlayers/context-security";
import { parseCustomModelIdentifier, resolveProvider } from "@getlayers/custom-model-providers";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, readJson } from "@/lib/http";
import { logEvent, requestContext } from "@/lib/logger";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requireEditorProject } from "@/features/editor-platform/access";
import { captureEdit } from "@/features/editor-platform/checkpoints";
import { EventReplay } from "@/features/studio/event-replay";
import {
  encodeSse,
  getStudioEngineConfig,
  isStudioEngineConfigured,
  iterateStudioSse,
  safeEngineError,
  studioEngineRequest,
} from "@/features/studio/engine-client";
import { POST as legacyEditStreamPOST } from "@/app/api/editor/projects/[id]/edit/stream/route";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MODES = ["auto", "chat", "explain", "review", "build", "debug", "test", "terminal"] as const;
type StudioMode = (typeof MODES)[number];

const schema = z.object({
  structuredEvents: z.boolean().optional(),
  projectId: z.string().trim().min(1).max(160),
  prompt: z.string().trim().min(2).max(8000),
  mode: z.enum(MODES).optional().default("auto"),
  lockedMode: z.enum(["chat", "explain", "review", "build", "debug", "test", "terminal"]).optional(),
  modelConfigId: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

const READ_ONLY_MODES = new Set(["chat", "explain", "review"]);
const EDIT_VERBS = /\b(create|add|build|implement|change|make|update|rename|replace|remove|delete|hide|show|set|style|redesign|refactor|convert|insert|move|resize|center|align|turn|fix|repair|debug|wire)\b/i;
const EXPLAIN_OR_CHAT = /^(hi|hello|hey|yo|sup|thanks|thank you|ok|okay|cool|nice|great|how are you|good morning|good afternoon|good evening)\b|^(explain|why|what|how does|how do|how did|describe|tell me about|walk me through|review|audit)\b/i;

function modeLabel(mode: string): string {
  switch (mode) {
    case "chat":
      return "Chat";
    case "explain":
      return "Explain";
    case "review":
      return "Review";
    case "build":
      return "Build";
    case "debug":
      return "Debug";
    case "test":
      return "Test";
    case "terminal":
      return "Terminal";
    default:
      return "Auto";
  }
}

function profileForMode(mode: string): string {
  if (mode === "chat" || mode === "explain") return "chat";
  if (mode === "test" || mode === "review") return "reasoning";
  if (mode === "terminal") return "fast";
  return "coding";
}

function likelyEditPrompt(prompt: string): boolean {
  const lowered = prompt.trim().toLowerCase();
  if (EXPLAIN_OR_CHAT.test(lowered)) return false;
  return EDIT_VERBS.test(lowered);
}

function friendlyError(error: unknown): { code: string; message: string; status: number } {
  if (isAppError(error)) {
    const rawMessage = error.message || "The Studio engine could not complete the request.";
    if (/sandbox service returned 404|sandbox.*404|404.*sandbox/i.test(rawMessage)) {
      return { code: "SANDBOX_UNAVAILABLE", message: "Workspace was restarted. Your edit was not applied. Retry.", status: 503 };
    }
    if (/sandbox|workspace.*unavailable/i.test(rawMessage) && !/temporarily unavailable/i.test(rawMessage)) {
      return { code: "SANDBOX_UNAVAILABLE", message: "Workspace temporarily unavailable - retry.", status: 503 };
    }
    const safeCodes = new Set(["ENTITLEMENT_REQUIRED", "SANDBOX_UNAVAILABLE", "STUDIO_CANCELLED", "NOT_FOUND", "FORBIDDEN", "VALIDATION_ERROR", "SERVICE_UNAVAILABLE", "SERVICE_UNAVAILABLE"]);
    return {
      code: safeCodes.has(error.code) ? error.code : "AGENT_FAILED",
      message: rawMessage.slice(0, 400),
      status: error.status,
    };
  }
  return { code: "AGENT_FAILED", message: "The Studio engine could not complete the request. Please retry.", status: 500 };
}

function compactVerification(raw: unknown, recovered: boolean): Record<string, unknown> {
  const verification = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const checks = verification.checks && typeof verification.checks === "object" ? (verification.checks as Record<string, unknown>) : {};
  const vision = verification.visionChecks && typeof verification.visionChecks === "object" ? (verification.visionChecks as Record<string, unknown>) : {};
  const readOnly = verification.readOnly === true;
  const smokeTests = Array.isArray(verification.smokeTests) ? (verification.smokeTests as Array<Record<string, unknown>>) : [];
  const testsRun = smokeTests.length > 0 || checks.tests === "passed" || checks.tests === "failed";
  const buildOk = readOnly ? null : verification.buildOk === true || checks.build === "passed";
  const visionPassed = readOnly ? null : verification.visionPassed === true || vision.passed === true || checks.pixel_check === "passed";
  const testsOk = readOnly ? null : verification.testsOk === true || (smokeTests.length > 0 ? smokeTests.every((item) => item.passed === true) : checks.tests === "passed" || (checks.tests === "skipped" && !testsRun));
  const failedReasons = Array.isArray(verification.failedReasons) ? (verification.failedReasons as unknown[]).map((item) => String(item)).slice(0, 6) : [];
  return {
    ok: verification.ok === true,
    buildOk,
    previewOk: visionPassed,
    visionPassed,
    testsOk,
    readOnly,
    recovered,
    smokeTests,
    checks,
    domChecks: verification.domChecks ?? {},
    pixelSamples: vision.pixelSamples ?? [],
    failedReasons,
  };
}

async function resolveModel(auth: AuthContext, requestedId?: string): Promise<{ id: string; displayName: string; provider: string; modelId: string }> {
  const store = getStore();
  if (requestedId?.startsWith("custom:")) {
    return { id: requestedId, displayName: "Custom model", provider: "custom", modelId: requestedId.slice(7) };
  }
  const all = await store.listModelConfigs(true);
  let model = requestedId ? all.find((item) => item.id === requestedId) : undefined;
  if (requestedId && !model) {
    const customParsed = parseCustomModelIdentifier(requestedId);
    if (customParsed) {
      const provider = await resolveProvider(customParsed.providerKey, store);
      if (provider && provider.is_enabled !== false) {
        return {
          id: `custom:${customParsed.providerKey}/${customParsed.modelId}`,
          displayName: `${provider.display_name || customParsed.providerKey} · ${customParsed.modelId}`,
          provider: `custom:${customParsed.providerKey}`,
          modelId: customParsed.modelId,
        };
      }
    }
    throw new AppError("MODEL_NOT_AVAILABLE", "The selected model no longer exists. Pick another model.", 404);
  }
  if (!model) throw new AppError("MODEL_NOT_AVAILABLE", "Select an AI model in the Studio editor before sending a prompt.", 400);
  if (!model.is_enabled) throw new AppError("MODEL_DISABLED", `${model.display_name} has been disabled by the workspace admin. Pick another model.`, 403);
  if (!model.allowed_plans.includes(auth.plan)) {
    throw new AppError("MODEL_NOT_AVAILABLE", `${model.display_name} is not included in the ${auth.plan} plan. Choose another model or upgrade.`, 402);
  }
  return { id: model.id, displayName: model.display_name, provider: model.provider, modelId: model.model_id };
}

async function currentEditsRemaining(orgId: string): Promise<number | null> {
  const store = getStore();
  const entitlements = await store.getEntitlements(orgId);
  const row = entitlements.find((item) => item.feature === "ai_edits");
  if (!row) return null;
  const limit = Number(row.limit_value);
  if (!Number.isFinite(limit) || limit < 0) return null;
  return Math.max(0, limit - Number(row.used_value));
}

async function readEngineChangedOperations(auth: AuthContext, projectId: string, changedPaths: string[], existingPaths: Set<string>): Promise<AiOperation[]> {
  const operations: AiOperation[] = [];
  for (const rawPath of changedPaths.slice(0, 60)) {
    let path: string;
    try {
      path = validateProjectPath(rawPath);
    } catch {
      continue;
    }
    if (isSensitivePath(path)) continue;
    const encoded = path.split("/").map((part) => encodeURIComponent(part)).join("/");
    const response = await studioEngineRequest(auth, { path: `/api/v1/files/${encodeURIComponent(projectId)}/${encoded}`, projectId });
    if (response.status === 404) {
      if (existingPaths.has(path) && path !== "index.html") {
        operations.push({ op: "delete_file", path, summary: `Deleted ${path}` });
      }
      continue;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw safeEngineError(response.status, body);
    }
    const body = (await response.json()) as { content?: unknown };
    if (typeof body.content !== "string") throw new AppError("AGENT_FAILED", "The Studio engine returned an invalid file update.", 502);
    operations.push({
      op: existingPaths.has(path) ? "update_file" : "create_file",
      path,
      content: body.content,
      summary: existingPaths.has(path) ? `Updated ${path}` : `Created ${path}`,
    });
  }
  return operations;
}

function responsePayloadMessage(message: ChatMessageRow) {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    created_at: message.created_at,
    run_id: message.run_id,
    model_config_id: message.model_config_id,
    tool_calls: message.tool_calls,
  };
}

async function isStudioEngineReachable(): Promise<boolean> {
  if (!isStudioEngineConfigured()) return false;
  const config = getStudioEngineConfig();
  if (!config) return false;
  try {
    const res = await fetch(`${config.baseUrl}/api/v1/health/ready`, {
      method: "GET",
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const { requestId } = requestContext(request);
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`ai-edit:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many AI edit requests. Wait a moment and try again.");
    const input = await readJson(request, schema);
    const { project } = await requireEditorProject(auth, input.projectId);
    const replayOwner = JSON.stringify([auth.orgId, auth.userId, project.id, input.idempotencyKey]);
    const cursor = request.headers.get("Last-Event-ID");
    if (cursor) return EventReplay.resume(replayOwner, cursor);

    // Route to the built-in TypeScript edit stream when the Python engine is not
    // configured OR not reachable, so Studio never stalls on "temporarily unavailable".
    if (!(await isStudioEngineReachable())) {
      const legacyBody = JSON.stringify({
        prompt: input.prompt,
        ...(input.modelConfigId ? { modelConfigId: input.modelConfigId } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      });
      const legacyRequest = new Request(new URL(`/api/editor/projects/${encodeURIComponent(project.id)}/edit/stream`, request.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: legacyBody,
      });
      return legacyEditStreamPOST(legacyRequest, { params: Promise.resolve({ id: project.id }) });
    }

    const store = getStore();
    if (await store.isFeatureEnabled("maintenance_mode", false)) {
      throw new AppError("FORBIDDEN", "Studio edits are paused for scheduled maintenance. Please try again shortly.", 503);
    }
    if (input.idempotencyKey) {
      const existing = await store.findGenerationRunByKey(auth.orgId, input.idempotencyKey);
      if (existing) {
        if (existing.project_id !== project.id) throw new AppError("CONFLICT", "This idempotency key is already bound to another project.", 409);
        if (existing.user_id && existing.user_id !== auth.userId) throw new AppError("CONFLICT", "This idempotency key belongs to a different user.", 409);
        throw new AppError("CONFLICT", "This request was already submitted. Start a new message.", 409, { code: "DUPLICATE_REQUEST" });
      }
    }

    const model = await resolveModel(auth, input.modelConfigId);
    const explicitMode = input.lockedMode ?? (input.mode !== "auto" ? input.mode : undefined);
    const reservedForEdit = explicitMode ? !READ_ONLY_MODES.has(explicitMode) : likelyEditPrompt(input.prompt);
    let quotaHeld = false;
    let streamSettled = false;
    if (reservedForEdit) {
      await store.consumeEntitlement(auth.orgId, "ai_edits", 1);
      quotaHeld = true;
    }

    const session = await store.getOrCreateChatSession(project.id, auth.orgId, auth.userId);
    const historyRows = await store.getChatMessages(session.id, 100);
    const history = historyRows
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message, index) => ({ role: message.role, content: message.content.slice(0, index < historyRows.length - 6 ? 240 : 1200) }));
    const canonicalRows = (await store.getProjectFiles(project.id)).filter((file) => !isSensitivePath(file.path));
    const files = Object.fromEntries(canonicalRows.map((file) => [file.path, file.content]));
    const existingPaths = new Set(canonicalRows.map((file) => file.path));
    const remainingAfterReserve = await currentEditsRemaining(auth.orgId);

    const userMessage = await store.addChatMessage({
      session_id: session.id,
      project_id: project.id,
      role: "user",
      content: input.prompt,
      model_config_id: model.id.startsWith("custom:") ? null : model.id,
    });
    const generationRun = await store.createGenerationRun({
      project_id: project.id,
      session_id: session.id,
      org_id: auth.orgId,
      user_id: auth.userId,
      model_config_id: model.id.startsWith("custom:") ? null : model.id,
      prompt_message_id: userMessage.id,
      idempotency_key: input.idempotencyKey ?? null,
    });
    const studioRun = await store.insertRow("studio_agent_runs", {
      org_id: auth.orgId,
      project_id: project.id,
      session_id: session.id,
      generation_run_id: generationRun.id,
      user_id: auth.userId,
      model_id: model.modelId,
      model_provider: model.provider,
      user_prompt: input.prompt,
      task_type: null,
      plan: {},
      status: "running",
      stages: [],
      tool_calls: [],
      verification: {},
      token_usage: {},
      summary: null,
      error: null,
      created_at: nowIso(),
      updated_at: nowIso(),
      completed_at: null,
    });
    const studioRunId = String(studioRun.id);
    const engineTaskId = input.idempotencyKey ?? `studio-${randomUUID()}`;
    const enginePromptMode = explicitMode ? explicitMode : "auto";
    const profileKey = profileForMode(explicitMode ?? "auto");
    const config = getStudioEngineConfig();
    if (!config) throw new AppError("SERVICE_UNAVAILABLE", "Studio engine is not configured.", 503);

    const encoder = new TextEncoder();
    const replay = input.structuredEvents ? new EventReplay(replayOwner) : null;
    let detached = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: string, payload: unknown) => {
          if (closed) return;
          try {
            if (replay) {
              const names: Record<string, string> = { status: "started", stage_progress: "stage", result: "summary", committed: "patch_applied" };
              const type = `task.${names[event] ?? event}`;
              const id = randomUUID();
              const call = payload as Record<string, unknown> | null;
              const data = event === "tool_call" ? { tool: call?.tool, success: call?.success } : payload;
              const envelope = { id, type, timestamp: new Date().toISOString(), run_id: studioRunId, data, source: event };
              const bytes = replay.publish(id, encodeSse(type, envelope));
              if (!detached) controller.enqueue(bytes);
            } else controller.enqueue(encoder.encode(encodeSse(event, payload)));
          } catch {
            closed = true;
          }
        };
        const refundIfReserved = async () => {
          if (!quotaHeld) return;
          quotaHeld = false;
          await store.refundEntitlement(auth.orgId, "ai_edits", 1).catch((error: unknown) => {
            logEvent("warn", "studio.engine.quota_refund_failed", { requestId, orgId: auth.orgId, projectId: project.id, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" });
          });
        };
        const persistFailure = async (friendly: { code: string; message: string; status: number }, stages: unknown[] = []) => {
          await refundIfReserved();
          const compact = compactVerification({}, false);
          const meta = {
            tool: "studio_engine",
            status: "failed",
            failed: true,
            friendly: true,
            stages,
            verification: compact,
            recovered: false,
            error_code: friendly.code,
            engine_run_id: null,
          };
          const assistant = await store.addChatMessage({
            session_id: session.id,
            project_id: project.id,
            role: "assistant",
            content: `I couldn't finish that edit: ${friendly.message}`,
            model_config_id: model.id.startsWith("custom:") ? null : model.id,
            run_id: generationRun.id,
            tool_calls: [meta],
          }).catch(() => null);
          await store.updateGenerationRun(generationRun.id, { status: "failed", error: friendly.message.slice(0, 500), finished_at: nowIso() }).catch(() => undefined);
          await store.updateRows("studio_agent_runs", { id: studioRunId }, {
            status: "failed",
            summary: friendly.message.slice(0, 2000),
            error: friendly.message.slice(0, 500),
            error_code: friendly.code,
            stages,
            verification: compact,
            tool_calls: [meta],
            completed_at: nowIso(),
            updated_at: nowIso(),
          }).catch(() => undefined);
          return assistant;
        };

        try {
          send("status", { label: "Queued", status: "running", stages: [] });
          const upstream = await studioEngineRequest(auth, {
            path: "/api/v1/agent/task",
            method: "POST",
            projectId: project.id,
            sessionId: session.id,
            signal: request.signal,
            timeoutMs: config.streamTimeoutMs,
            raw: true,
            body: {
              project_id: project.id,
              message: input.prompt,
              mode: enginePromptMode,
              locked_mode: explicitMode ?? null,
              files,
              conversation_id: session.id,
              session_id: session.id,
              model_profile: profileKey,
              model_config_id: model.id,
              edits_remaining: remainingAfterReserve,
              history,
              task_id: engineTaskId,
            },
          });
          if (!upstream.ok) {
            const body = await upstream.json().catch(() => null);
            throw safeEngineError(upstream.status, body);
          }
          let engineResult: Record<string, unknown> | null = null;
          let engineError: { code?: unknown; message?: unknown; status?: unknown } | null = null;
          for await (const event of iterateStudioSse(upstream)) {
            if (event.event === "result" && event.data && typeof event.data === "object") {
              engineResult = event.data as Record<string, unknown>;
              continue;
            }
            if (event.event === "done") continue;
            if (event.event === "error" && event.data && typeof event.data === "object") {
              engineError = event.data as { code?: unknown; message?: unknown; status?: unknown };
            }
            send(event.event, event.data);
          }
          if (!engineResult) {
            const code = typeof engineError?.code === "string" ? engineError.code : "AGENT_FAILED";
            const message = typeof engineError?.message === "string" && !/404/.test(engineError.message) ? engineError.message : "The Studio engine could not complete the request. Please retry.";
            const status = typeof engineError?.status === "number" ? engineError.status : 502;
            throw safeEngineError(status, { error: { code, message } });
          }

          const rawStatus = typeof engineResult.status === "string" ? engineResult.status : "failed";
          let finalStatus = rawStatus === "completed" ? "completed" : rawStatus === "cancelled" ? "cancelled" : "failed";
          const resultMode = typeof engineResult.mode === "string" ? engineResult.mode : explicitMode ?? "chat";
          const resultSummary = typeof engineResult.summary === "string" && engineResult.summary.trim() ? engineResult.summary.trim() : finalStatus === "completed" ? "Done." : "The task could not be completed.";
          const changedPaths = Array.isArray(engineResult.files_changed) ? (engineResult.files_changed as unknown[]).map((item) => String(item)).filter((item) => item.length > 0) : [];
          const verificationRaw = engineResult.verification;
          const recovered = engineResult.recovered === true;
          const stages = Array.isArray(engineResult.stages) ? (engineResult.stages as Array<Record<string, unknown>>) : [];
          const tokensUsed = Number(engineResult.tokens_used ?? 0);
          const tokenInput = Number.isFinite(tokensUsed) ? Math.floor(Math.max(0, tokensUsed) / 2) : 0;
          const tokenOutput = Number.isFinite(tokensUsed) ? Math.max(0, Math.trunc(tokensUsed) - tokenInput) : 0;
          const costUsd = Number.isFinite(Number(engineResult.cost_usd)) ? Math.max(0, Number(engineResult.cost_usd)) : 0;
          let changed: ChangedFileLike[] = [];
          let finalFriendly: { code: string; message: string; status: number } | null = null;
          let editApplied = false;
          let undoCheckpoint: string | undefined;

          if (finalStatus === "completed" && changedPaths.length > 0) {
            if (!quotaHeld) {
              try {
                await store.consumeEntitlement(auth.orgId, "ai_edits", 1);
                quotaHeld = true;
              } catch (error) {
                finalStatus = "failed";
                finalFriendly = friendlyError(error);
              }
            }
            if (!finalFriendly) {
              try {
                const operations = await readEngineChangedOperations(auth, project.id, changedPaths, existingPaths);
                if (operations.length > 0) {
                  const pre = await captureEdit(auth, project.id, studioRunId);
                  const applied = await store.applyFileOperations({
                    orgId: auth.orgId,
                    projectId: project.id,
                    userId: auth.userId,
                    promptMessageId: userMessage.id,
                    createdByAi: true,
                    operations,
                  });
                  changed = applied.changed
                    .filter((item) => !isSensitivePath(item.path))
                    .map((item) => ({ path: item.path, before: null, after: null, op: item.op, summary: item.summary }));
                  editApplied = changed.length > 0;
                  if (editApplied) undoCheckpoint = (await captureEdit(auth, project.id, studioRunId, pre.id).catch(() => null))?.id;
                }
              } catch (error) {
                finalStatus = "failed";
                finalFriendly = friendlyError(error);
                logEvent("warn", "studio.engine.commit_failed", { requestId, orgId: auth.orgId, projectId: project.id, code: finalFriendly.code });
              }
            }
          }
          if (finalStatus !== "completed" || !editApplied) {
            // Failed/cancelled runs and read-only/no-op replies are never charged an edit.
            await refundIfReserved();
          }
          if (!finalFriendly && finalStatus === "cancelled") {
            finalFriendly = { code: "STUDIO_CANCELLED", message: "Run cancelled before changes were committed.", status: 409 };
          }
          if (!finalFriendly && finalStatus === "failed") {
            const engineCode = typeof engineResult.error_code === "string" ? engineResult.error_code : "AGENT_FAILED";
            finalFriendly = { code: engineCode, message: resultSummary, status: 422 };
          }

          streamSettled = true;
          const editsRemaining = await currentEditsRemaining(auth.orgId);
          const compact = compactVerification(verificationRaw, recovered);
          const summaryMessage = finalStatus === "completed" ? resultSummary : finalStatus === "cancelled" ? "Run cancelled before changes were committed." : finalFriendly?.message ?? resultSummary;
          const toolMeta = {
            ...(undoCheckpoint ? { undoCheckpoint } : {}),
            tool: "studio_engine",
            status: finalStatus,
            mode: resultMode,
            mode_label: modeLabel(resultMode),
            mode_confidence: typeof engineResult.mode_confidence === "number" ? engineResult.mode_confidence : null,
            stages,
            verification: compact,
            recovered,
            friendly: true,
            summary: changed.map((item) => ({ path: item.path, summary: item.summary })),
            engine_run_id: typeof engineResult.run_id === "string" ? engineResult.run_id : null,
            edits_remaining: editsRemaining,
            quota_charged: quotaHeld && finalStatus === "completed" && editApplied,
            ...(finalFriendly ? { error_code: finalFriendly.code } : {}),
          };
          const assistantMessage = await store.addChatMessage({
            session_id: session.id,
            project_id: project.id,
            role: "assistant",
            content: summaryMessage.slice(0, 4000),
            model_config_id: model.id.startsWith("custom:") ? null : model.id,
            run_id: generationRun.id,
            tool_calls: [toolMeta],
          });
          const finalProject = editApplied
            ? await store.updateProject(project.id, { status: project.status === "deployed" ? "deployed" : "preview_ready" })
            : await store.getProject(project.id) ?? project;
          const finalFiles = (await store.getProjectFiles(project.id)).filter((file) => !isSensitivePath(file.path));
          const mappedStatus = finalStatus === "completed" ? "succeeded" : finalStatus === "cancelled" ? "cancelled" : "failed";
          await store.updateGenerationRun(generationRun.id, {
            status: finalStatus === "completed" ? "succeeded" : "failed",
            token_input: tokenInput,
            token_output: tokenOutput,
            cost_estimate: costUsd,
            error: finalStatus === "completed" ? null : summaryMessage.slice(0, 500),
            finished_at: nowIso(),
          });
          await store.updateRows("studio_agent_runs", { id: studioRunId }, {
            status: mappedStatus,
            mode: resultMode,
            mode_confidence: typeof engineResult.mode_confidence === "number" ? engineResult.mode_confidence : null,
            model_profile: profileKey,
            conversation_id: session.id,
            summary: summaryMessage.slice(0, 8000),
            tool_calls: [toolMeta],
            verification: compact,
            stages,
            token_usage: { input: tokenInput, output: tokenOutput, cost: costUsd, total: tokensUsed, model: model.modelId, provider: model.provider },
            token_input: tokenInput,
            token_output: tokenOutput,
            cost_usd: costUsd,
            error: finalStatus === "completed" ? null : summaryMessage.slice(0, 500),
            error_code: finalFriendly?.code ?? null,
            completed_at: nowIso(),
            updated_at: nowIso(),
          }).catch((error: unknown) => logEvent("warn", "studio.engine.run_persist_failed", { requestId, studioRunId, error: error instanceof Error ? error.message.slice(0, 160) : "unknown" }));
          await store.writeUsage({
            org_id: auth.orgId,
            user_id: auth.userId,
            event_type: finalStatus === "completed" ? "ai.edit" : "ai.edit_failed",
            metadata: {
              projectId: project.id,
              runId: generationRun.id,
              studioRunId,
              engineRunId: typeof engineResult.run_id === "string" ? engineResult.run_id : null,
              model: model.modelId,
              tokensIn: tokenInput,
              tokensOut: tokenOutput,
              mode: resultMode,
              changed: changed.map((item) => item.path),
              recovered,
              verificationOk: compact.ok,
              error: finalStatus === "completed" ? null : summaryMessage.slice(0, 200),
            },
          }).catch(() => undefined);
          await store.writeAudit({
            org_id: auth.orgId,
            actor_user_id: auth.userId,
            action: finalStatus === "completed" ? "ai.edit_applied" : finalStatus === "cancelled" ? "editor.run.cancelled" : "ai.edit_failed",
            resource_type: "project",
            resource_id: project.id,
            metadata: {
              runId: generationRun.id,
              studioRunId,
              engineRunId: typeof engineResult.run_id === "string" ? engineResult.run_id : null,
              mode: resultMode,
              changedFiles: changed.length,
              buildOk: compact.buildOk,
              previewOk: compact.previewOk,
              testsOk: compact.testsOk,
              recovered,
              quotaCharged: toolMeta.quota_charged,
            },
          }).catch(() => undefined);

          if (finalStatus === "completed") {
            const filesMeta = finalFiles.map((file) => ({ path: file.path, version: file.version, updated_at: file.updated_at, bytes: file.content.length }));
            const resultPayload = {
              run: { id: generationRun.id, status: "succeeded", token_input: tokenInput, token_output: tokenOutput, cost_estimate: costUsd },
              userMessage: responsePayloadMessage(userMessage),
              assistantMessage: responsePayloadMessage(assistantMessage),
              changed,
              files: filesMeta,
              model: { id: model.id, display_name: model.displayName, provider: model.provider, model_id: model.modelId },
              project: finalProject,
              idempotent: false,
              agent: {
                studioRunId: typeof engineResult.run_id === "string" ? engineResult.run_id : studioRunId,
                status: "succeeded",
                stages,
                verification: compact,
                recovered,
                taskType: resultMode.toUpperCase(),
                summary: summaryMessage,
                screenshotRefs: [],
                editAttempts: 1,
                mode: resultMode,
                modeLabel: modeLabel(resultMode),
                modeConfidence: typeof engineResult.mode_confidence === "number" ? engineResult.mode_confidence : null,
                editsRemaining,
                quotaCharged: toolMeta.quota_charged,
                engineRunId: typeof engineResult.run_id === "string" ? engineResult.run_id : null,
                readOnly: changed.length === 0,
              },
            };
            send("result", resultPayload);
            send("done", { runId: toolMeta.engine_run_id ?? studioRunId, status: "succeeded", mode: resultMode });
            logEvent("info", "studio.engine.chat.completed", { requestId, orgId: auth.orgId, projectId: project.id, mode: resultMode, changed: changed.length, recovered, quotaCharged: toolMeta.quota_charged });
          } else {
            const friendly = finalFriendly ?? { code: "AGENT_FAILED", message: summaryMessage, status: 422 };
            send("error", { code: friendly.code, message: friendly.message, status: friendly.status });
            send("done", { runId: toolMeta.engine_run_id ?? studioRunId, status: mappedStatus, code: friendly.code, mode: resultMode });
            logEvent("warn", "studio.engine.chat.failed", { requestId, orgId: auth.orgId, projectId: project.id, mode: resultMode, code: friendly.code });
          }
        } catch (error) {
          streamSettled = true;
          const friendly = friendlyError(error);
          const assistant = await persistFailure(friendly);
          if (assistant) send("assistant_fallback", { message: responsePayloadMessage(assistant), code: friendly.code });
          send("error", { code: friendly.code, message: friendly.message, status: friendly.status });
          send("done", { runId: engineTaskId, status: "failed", code: friendly.code });
          logEvent("warn", "studio.engine.chat.exception", { requestId, orgId: auth.orgId, projectId: project.id, code: friendly.code });
        } finally {
          replay?.finish();
          if (!closed && !detached) {
            closed = true;
            try {
              controller.close();
            } catch {
              // stream already closed
            }
          }
        }
      },
      cancel() {
        if (replay) { detached = true; return; }
        if (streamSettled) return;
        streamSettled = true;
        void studioEngineRequest(auth, { path: `/api/v1/agent/task/${encodeURIComponent(engineTaskId)}/cancel`, method: "POST", projectId: project.id, sessionId: session.id }).catch(() => undefined);
        if (quotaHeld) {
          quotaHeld = false;
          void store.refundEntitlement(auth.orgId, "ai_edits", 1).catch(() => undefined);
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return handleApiError(error, requestId);
  }
}
