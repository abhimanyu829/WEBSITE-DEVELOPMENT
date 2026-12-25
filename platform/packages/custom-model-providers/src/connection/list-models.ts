import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import type { CustomProviderConfig, CustomProviderRuntimeDeps } from "../types";

export async function listProviderModels(config: CustomProviderConfig, deps: CustomProviderRuntimeDeps = {}): Promise<string[]> {
  return new OpenAICompatibleAdapter(config, deps).listModels();
}
