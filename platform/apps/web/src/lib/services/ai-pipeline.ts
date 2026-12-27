import { assertWithinTokenBudget, compactMessages, isProviderConfigured, providerKeyName, runModel, type ChatTurn } from "@getlayers/ai";
import { getStore, nowIso } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import {
  AppError,
  type AiModelConfigRow,
  type AuthContext,
  type ChangedFileLike,
  type ChatMessageRow,
  type GenerationRunRow,
  type ProjectFileRow,
  type ProjectRow,
} from "@getlayers/shared";
import { enforceRateLimit } from "../rate-limit";
import { chargeAiEditCredits, ensurePlanCreditGrant } from "@/features/credits/credits";
import {
  listCustomStudioModels,
  parseCustomSelection,
  resolveCustomEndpointForOrg,
  resolvePhase6FallbackModel,
  runCustomProviderEditCompletion,
} from "@/features/custom-providers/runtime";
import type { ResolvedModelEndpoint } from "@getlayers/custom-model-providers";

export interface AiEditResult {
  run: GenerationRunRow;
  userMessage: ChatMessageRow;
  assistantMessage: ChatMessageRow;
  changed: ChangedFileLike[];
  files: ProjectFileRow[];
  model: Pick<AiModelConfigRow, "id" | "display_name" | "provider" | "model_id">;
  project: ProjectRow;
  idempotent: boolean;
}

async function resolveModel(orgPlan: AuthContext["plan"], requestedId?: string): Promise<AiModelConfigRow> {
  const store = getStore();
  const all = await store.listModelConfigs(true);
  let model: AiModelConfigRow | undefined;
  if (requestedId) {
    const found = all.find((m) => m.id === requestedId);
    if (!found) throw new AppError("MODEL_NOT_AVAILABLE", "The selected model no longer exists. Pick another model.", 404);
    if (!found.is_enabled) throw new AppError("MODEL_DISABLED", `${found.display_name} has been disabled by the workspace admin. Pick another model.`, 403);
    model = found;
  } else {
    const available = await store.availableModelsForPlan(orgPlan);
    model = available.find((m) => m.is_default) ?? available[0];
  }
  if (!model) throw new AppError("MODEL_NOT_AVAILABLE", "No AI model is enabled for your plan yet. Contact the workspace admin.", 403);
  if (!model.allowed_plans.includes(orgPlan)) {
    throw new AppError("MODEL_NOT_AVAILABLE", `${model.display_name} is not included in the ${orgPlan} plan. Choose another model or upgrade.`, 402);
  }
  return model;
}

export async function runAiEdit(input: {
  auth: AuthContext;
  projectId: string;
  prompt: string;
  modelConfigId?: string | undefined;
  idempotencyKey?: string | undefined;
}): Promise<AiEditResult> {
  const store = getStore();
  const { auth } = input;
  const project = await store.getProjectForOrg(input.projectId, auth.orgId);

  if (await store.isFeatureEnabled("maintenance_mode", false)) {
    throw new AppError("FORBIDDEN", "Studio edits are paused for scheduled maintenance. Please try again shortly.", 503);
  }

  // Idempotent replay: never double-apply or double-charge a retried request.
  if (input.idempotencyKey) {
    const existing = await store.findGenerationRunByKey(auth.orgId, input.idempotencyKey);
    if (existing) {
      if (existing.project_id !== project.id) {
        throw new AppError("CONFLICT", "This idempotency key is already bound to another project.", 409);
      }
      if (existing.status === "running") throw new AppError("CONFLICT", "This edit is already being applied. Give it a moment.", 409);
      const session = await store.getOrCreateChatSession(project.id, auth.orgId, auth.userId);
      const messages = await store.getChatMessages(session.id, 200);
      const userMessage = messages.find((m) => m.id === existing.prompt_message_id) ?? messages.filter((m) => m.role === "user").slice(-1)[0];
      const assistantMessage = messages.find((m) => m.run_id === existing.id && m.role === "assistant");
      if (userMessage && assistantMessage) {
        const versions = existing.prompt_message_id
          ? (await store.listFileVersions(project.id)).filter((v) => v.prompt_message_id === existing.prompt_message_id)
          : [];
        const changed: ChangedFileLike[] = versions.map((v) => ({ path: v.path, before: null, after: v.content, op: "update_file", summary: existing.status === "succeeded" ? "Applied earlier edit" : "Previous attempt" }));
        const model = existing.model_config_id ? await store.getModelConfig(existing.model_config_id) : null;
        return {
          run: existing,
          userMessage,
          assistantMessage,
          changed,
          files: await store.getProjectFiles(project.id),
          model: {
            id: model?.id ?? "unknown",
            display_name: model?.display_name ?? "AI model",
            provider: model?.provider ?? "getlayers",
            model_id: model?.model_id ?? "unknown",
          },
          project: (await store.getProject(project.id)) ?? project,
          idempotent: true,
        };
      }
    }
  }

  const customSelection = parseCustomSelection(input.modelConfigId);
  let customResolved: ResolvedModelEndpoint | null = null;
  if (customSelection) {
    try {
      customResolved = await resolveCustomEndpointForOrg({ orgId: auth.orgId, modelId: input.modelConfigId ?? customSelection.compositeId });
    } catch (error) {
      if (error instanceof AppError && (error.code === "FEATURE_RESTRICTED" || error.code === "MODEL_NOT_AVAILABLE")) throw error;
      customResolved = null;
    }
  }
  const model: AiModelConfigRow = customResolved
    ? {
        id: `custom:${customResolved.providerKey}/${customResolved.modelId}`,
        provider: "openai",
        model_id: customResolved.modelId,
        display_name: `${customResolved.config.display_name} · ${customResolved.modelId}`,
        description: `Custom provider ${customResolved.providerKey}`,
        is_enabled: true,
        allowed_plans: [],
        max_tokens_per_run: Number(customResolved.planPolicy.max_tokens_per_request ?? 12000),
        rate_limit_per_minute: 30,
        system_prompt: null,
        allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
        input_price_per_mtok: 0,
        output_price_per_mtok: 0,
        is_default: false,
        created_by: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }
    : await resolveModel(auth.plan, customSelection ? undefined : input.modelConfigId);
  if (!customResolved && model.provider !== "getlayers") {
    if (!(await store.isFeatureEnabled("premium_models", true))) {
      throw new AppError("MODEL_NOT_AVAILABLE", "Premium models are temporarily disabled by the platform admin.", 503);
    }
    await store.checkEntitlement(auth.orgId, "premium_models", 1);
  }
  if (!customResolved && !isProviderConfigured(model.provider)) {
    throw new AppError(
      "PROVIDER_NOT_CONFIGURED",
      `${model.display_name} needs ${providerKeyName(model.provider)} on the server. Ask the admin to configure it or switch to Studio Local Engine.`,
      503,
    );
  }

  await enforceRateLimit(
    `ai:${auth.orgId}:${model.id}`,
    Math.max(1, model.rate_limit_per_minute),
    60_000,
    `${model.display_name} is receiving too many requests. Wait a moment and try again.`,
  );
  await store.checkEntitlement(auth.orgId, "ai_edits", 1);
  await ensurePlanCreditGrant(auth.orgId, auth.userId);

  const session = await store.getOrCreateChatSession(project.id, auth.orgId, auth.userId);
  const historyRows = await store.getChatMessages(session.id, 16);
  const compacted = compactMessages(
    historyRows
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    6000,
  );
  const history: ChatTurn[] = [...(compacted.summary ? [{ role: "assistant" as const, content: compacted.summary }] : []), ...compacted.messages];

  let initialFiles = await store.getProjectFiles(project.id);
  const editableContextFiles = initialFiles.filter((f) => !(f.content.length > 120_000 && /\.(mjs|min\.js|map)$/i.test(f.path)));
  const effectiveTokenBudget = Math.max(model.max_tokens_per_run, 1_500_000);
  assertWithinTokenBudget({
    contextText: `${editableContextFiles.map((f) => f.content).join("\n")}\n${input.prompt}\n${history.map((h) => h.content).join("\n")}`,
    maxTokensPerRun: effectiveTokenBudget,
  });

  const storageModelConfigId = customResolved ? null : model.id;
  const userMessage = await store.addChatMessage({
    session_id: session.id,
    project_id: project.id,
    role: "user",
    content: input.prompt,
    model_config_id: storageModelConfigId,
  });
  const run = await store.createGenerationRun({
    project_id: project.id,
    session_id: session.id,
    org_id: auth.orgId,
    user_id: auth.userId,
    model_config_id: storageModelConfigId,
    prompt_message_id: userMessage.id,
    idempotency_key: input.idempotencyKey ?? null,
  });

  const totalInput = { tokens: 0 };
  const totalOutput = { tokens: 0 };
  let totalCost = 0;
  const totals = {
    add(result: { tokenInput: number; tokenOutput: number; costEstimate: number }) {
      totalInput.tokens += result.tokenInput;
      totalOutput.tokens += result.tokenOutput;
      totalCost += result.costEstimate;
    },
  };
  const allChanged: ChangedFileLike[] = [];
  const sandbox = getSandboxProvider();
  let handleId: string | null = null;

  try {
    let currentFiles = initialFiles.map((f) => ({ path: f.path, content: f.content }));
    let promptForTurn = input.prompt;
    let historyForTurn = history;
    let finalMessage = "Applied the requested changes.";
    let lastChanged: ChangedFileLike[] = [];
    let activeModel: AiModelConfigRow = model;
    let activeCustom: ResolvedModelEndpoint | null = customResolved;

    for (let attempt = 0; attempt <= 2; attempt += 1) {
      let result;
      if (activeCustom) {
        try {
          result = await runCustomProviderEditCompletion({
            orgId: auth.orgId,
            resolved: activeCustom,
            prompt: promptForTurn,
            files: currentFiles,
            history: historyForTurn,
            requestId: run.id,
          });
        } catch (error) {
          if (error instanceof AppError && error.code === "FEATURE_RESTRICTED") throw error;
          const fallback = await resolvePhase6FallbackModel({ orgId: auth.orgId, plan: auth.plan });
          if (!fallback) throw error;
          await store.writeAudit({
            org_id: auth.orgId,
            actor_user_id: auth.userId,
            action: "custom_provider.fallback",
            resource_type: "project",
            resource_id: project.id,
            metadata: {
              runId: run.id,
              providerKey: activeCustom.providerKey,
              modelId: activeCustom.modelId,
              fallbackProvider: fallback.provider,
              fallbackModelId: fallback.model_id,
              error: error instanceof Error ? error.message.slice(0, 200) : "custom provider failed",
            },
          });
          activeModel = fallback;
          activeCustom = null;
          result = await runModel({ config: fallback, prompt: promptForTurn, files: currentFiles, history: historyForTurn });
        }
      } else {
        result = await runModel({ config: activeModel, prompt: promptForTurn, files: currentFiles, history: historyForTurn });
      }
      totals.add(result);
      finalMessage = result.plan.message;
      if (result.plan.operations.length === 0) {
        lastChanged = [];
        break;
      }
      const applied = await store.applyFileOperations({
        orgId: auth.orgId,
        projectId: project.id,
        userId: auth.userId,
        promptMessageId: userMessage.id,
        createdByAi: true,
        operations: result.plan.operations,
      });
      lastChanged = applied.changed;
      allChanged.push(...applied.changed);
      currentFiles = applied.files.map((f) => ({ path: f.path, content: f.content }));

      if (!handleId) {
        const handle = await sandbox.create({ orgId: auth.orgId, projectId: project.id, ttlSeconds: 1800 });
        handleId = handle.id;
      }
      const build = await sandbox.build(handleId, currentFiles);
      if (build.ok) break;

      if (attempt === 2) {
        throw new AppError("BUILD_FAILED", `The edit was applied but failed verification: ${build.issues.join(" ")}`, 422, { log: build.log, issues: build.issues });
      }
      promptForTurn = `Your previous edit was applied but failed verification with these issues:\n- ${build.issues.join("\n- ")}\n\nBuild log:\n${build.log}\n\nFix the project so verification passes. Return a complete corrected JSON edit plan based on the current files.`;
      historyForTurn = [];
    }

    const finalFiles = await store.getProjectFiles(project.id);
    const assistantMessage = await store.addChatMessage({
      session_id: session.id,
      project_id: project.id,
      role: "assistant",
      content: finalMessage,
      model_config_id: storageModelConfigId,
      run_id: run.id,
      tool_calls: lastChanged.length > 0 ? [{ tool: "apply_operations", changed: lastChanged.map((c) => c.path), summary: lastChanged.map((c) => ({ path: c.path, summary: c.summary })) }] : null,
    });
    const finished = await store.updateGenerationRun(run.id, {
      status: "succeeded",
      token_input: totalInput.tokens,
      token_output: totalOutput.tokens,
      cost_estimate: totalCost,
      finished_at: nowIso(),
    });
    if (lastChanged.length > 0) {
      await store.consumeEntitlement(auth.orgId, "ai_edits", 1);
    }
    await chargeAiEditCredits({ orgId: auth.orgId, userId: auth.userId, operationId: run.id });
    const updatedProject = await store.updateProject(project.id, {
      status: project.status === "deployed" ? "deployed" : "preview_ready",
    });
    await store.writeUsage({
      org_id: auth.orgId,
      user_id: auth.userId,
      event_type: "ai.edit",
      metadata: { projectId: project.id, runId: run.id, model: model.model_id, tokensIn: totalInput.tokens, tokensOut: totalOutput.tokens, changed: lastChanged.map((c) => c.path) },
    });
    await store.writeAudit({
      org_id: auth.orgId,
      actor_user_id: auth.userId,
      action: "ai.edit_applied",
      resource_type: "project",
      resource_id: project.id,
      metadata: { runId: run.id, model: model.model_id, changedFiles: lastChanged.length, tokens: totalInput.tokens + totalOutput.tokens },
    });
    return {
      run: finished,
      userMessage,
      assistantMessage,
      changed: allChanged,
      files: finalFiles,
      model: {
        id: model.id,
        display_name: model.display_name,
        provider: (activeCustom ? `custom:${activeCustom.providerKey}` : activeModel.provider) as AiModelConfigRow["provider"],
        model_id: activeModel.model_id,
      },
      project: updatedProject,
      idempotent: false,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The edit could not be completed.";
    await store.updateGenerationRun(run.id, {
      status: "failed",
      token_input: totalInput.tokens,
      token_output: totalOutput.tokens,
      cost_estimate: totalCost,
      error: message,
      finished_at: nowIso(),
    });
    await store.addChatMessage({
      session_id: session.id,
      project_id: project.id,
      role: "assistant",
      content: `I couldn't finish that edit: ${message}`,
      model_config_id: storageModelConfigId,
      run_id: run.id,
    });
    await store.writeUsage({
      org_id: auth.orgId,
      user_id: auth.userId,
      event_type: "ai.edit_failed",
      metadata: { projectId: project.id, runId: run.id, model: model.model_id, error: message.slice(0, 300) },
    });
    throw error;
  } finally {
    if (handleId) await sandbox.destroy(handleId).catch(() => undefined);
  }
}
