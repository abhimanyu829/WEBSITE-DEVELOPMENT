import { AppError } from "@getlayers/shared";
import type { AgentTaskType } from "../orchestrator/task-classifier";

export interface ModelCapabilityDescriptor {
  id: string;
  provider: string;
  modelId: string;
  displayName: string;
  enabled: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  toolCalling: boolean;
  coding: boolean;
  reasoning: boolean;
  streaming: boolean;
  inputPricePerMtok: number;
  outputPricePerMtok: number;
  providerConfigured: boolean;
  selfHosted?: boolean;
}

export interface TaskModelRoute {
  taskType: AgentTaskType;
  modelConfigId: string;
  provider: string;
  modelId: string;
  requiredCapabilities: string[];
  fallbackModelConfigId?: string | null;
  fallbackProvider?: string | null;
  fallbackModelId?: string | null;
  enabled: boolean;
  privacyPolicyId?: string | null;
}

export interface PrivacyPolicyConfig {
  key?: string;
  dataRetentionPolicy: string;
  trainingDataUsage: string;
  regionalProcessing?: string | null;
  contextTransmissionPolicy: string;
  maxSourceContextBytes: number;
  secretRedaction: boolean;
  selfHostedAllowed?: boolean;
}

export const DEFAULT_PRIVACY_POLICY: PrivacyPolicyConfig = {
  key: "default",
  dataRetentionPolicy: "none",
  trainingDataUsage: "prohibited",
  contextTransmissionPolicy: "redacted_minimal",
  maxSourceContextBytes: 120_000,
  secretRedaction: true,
};

export function requiredCapabilitiesForTask(taskType: AgentTaskType): string[] {
  switch (taskType) {
    case "visual_only":
    case "frontend_functionality":
      return ["coding"];
    case "backend_functionality":
    case "database_modification":
    case "authentication_modification":
    case "payment_modification":
    case "connector_integration":
    case "mcp_functionality":
    case "security_configuration":
    case "deployment_modification":
    case "external_infrastructure_operation":
    case "destructive_operation":
      return ["coding", "tool_calling"];
    default:
      return ["coding"];
  }
}

export function modelSupportsCapabilities(model: ModelCapabilityDescriptor, capabilities: string[]): boolean {
  return capabilities.every((capability) => {
    if (capability === "coding") return model.coding;
    if (capability === "tool_calling" || capability === "tools") return model.toolCalling;
    if (capability === "reasoning") return model.reasoning;
    if (capability === "streaming") return model.streaming;
    return true;
  });
}

export interface ModelSelection {
  model: ModelCapabilityDescriptor;
  route: TaskModelRoute;
  usedFallback: boolean;
  privacyPolicy: PrivacyPolicyConfig;
  capabilities: string[];
}

/**
 * Admin-configurable per-task-category model routing (Phase 25).
 * Never silently substitutes a model lacking required capabilities or credentials: it fails closed.
 */
export function selectModelForTask(input: {
  taskType: AgentTaskType;
  routes: TaskModelRoute[];
  models: ModelCapabilityDescriptor[];
  privacyPolicy?: PrivacyPolicyConfig | null;
  requireProviderConfigured?: boolean;
  requestedCapabilities?: string[];
}): ModelSelection {
  const route = input.routes.find((item) => item.enabled && item.taskType === input.taskType);
  if (!route) throw new AppError("MODEL_NOT_AVAILABLE", `No enabled model route is configured for task category "${input.taskType}".`, 409);
  const capabilities = Array.from(new Set([...requiredCapabilitiesForTask(input.taskType), ...route.requiredCapabilities, ...(input.requestedCapabilities ?? [])]));
  const check = (descriptor: ModelCapabilityDescriptor | undefined, provider: string, modelId: string): ModelCapabilityDescriptor => {
    if (!descriptor) throw new AppError("MODEL_NOT_AVAILABLE", `Configured model ${provider}/${modelId} for "${input.taskType}" does not exist.`, 409);
    if (!descriptor.enabled) throw new AppError("MODEL_DISABLED", `Configured model ${descriptor.displayName} is disabled.`, 403);
    if (input.requireProviderConfigured !== false && !descriptor.providerConfigured) {
      throw new AppError("PROVIDER_NOT_CONFIGURED", `Configured model ${descriptor.displayName} (${descriptor.provider}) is not configured on the server.`, 503);
    }
    if (!modelSupportsCapabilities(descriptor, capabilities)) {
      throw new AppError("MODEL_NOT_AVAILABLE", `Model ${descriptor.displayName} does not support required capabilities: ${capabilities.filter((c) => !modelSupportsCapabilities(descriptor, [c])).join(", ")}. The gateway never silently falls back to an incompatible model.`, 409);
    }
    return descriptor;
  };
  const primaryModel = input.models.find((model) => model.id === route.modelConfigId) ?? input.models.find((m) => m.provider === route.provider && m.modelId === route.modelId);
  const privacy = input.privacyPolicy ?? DEFAULT_PRIVACY_POLICY;
  try {
    const primary = check(primaryModel, route.provider, route.modelId);
    return { model: primary, route, usedFallback: false, privacyPolicy: privacy, capabilities };
  } catch (error) {
    // Only fall back when an admin explicitly configured a fallback with the same required capabilities.
    if (!route.fallbackModelConfigId && !route.fallbackModelId) throw error;
    const fallbackProvider = route.fallbackProvider ?? route.provider;
    const fallbackModelId = route.fallbackModelId ?? route.modelId;
    const fallbackModel = input.models.find((model) => model.id === route.fallbackModelConfigId) ?? input.models.find((m) => m.provider === fallbackProvider && m.modelId === fallbackModelId);
    const fallback = check(fallbackModel, fallbackProvider, fallbackModelId);
    return { model: fallback, route, usedFallback: true, privacyPolicy: privacy, capabilities };
  }
}

export function enforcePrivacyPolicy(input: { policy: PrivacyPolicyConfig; contextBytes: number; includesSecrets: boolean }): void {
  if (input.contextBytes > input.policy.maxSourceContextBytes) {
    throw new AppError("VALIDATION_ERROR", "Project context exceeds the configured privacy policy maximum source-context size.", 413);
  }
  if (input.includesSecrets) {
    throw new AppError("FORBIDDEN", "Secrets were detected in model context; transmission is blocked by the privacy policy.", 403);
  }
  if (input.policy.contextTransmissionPolicy === "none") {
    throw new AppError("FORBIDDEN", "Model privacy policy prohibits transmitting project context for this model.", 403);
  }
}
