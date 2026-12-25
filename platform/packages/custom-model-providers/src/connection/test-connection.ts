import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import type { CustomProviderConfig, CustomProviderRuntimeDeps, CustomProviderTestResult } from "../types";

export async function testProviderConnection(
  config: CustomProviderConfig,
  deps: CustomProviderRuntimeDeps = {},
): Promise<CustomProviderTestResult> {
  return new OpenAICompatibleAdapter(config, deps).testConnection();
}
