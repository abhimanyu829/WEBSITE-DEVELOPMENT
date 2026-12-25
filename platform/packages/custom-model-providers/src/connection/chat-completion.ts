import { OpenAICompatibleAdapter } from "../adapters/openai-compatible";
import type {
  CustomProviderChatInput,
  CustomProviderChatResult,
  CustomProviderConfig,
  CustomProviderRuntimeDeps,
} from "../types";

export async function callProviderChatCompletion(
  config: CustomProviderConfig,
  input: CustomProviderChatInput,
  deps: CustomProviderRuntimeDeps = {},
): Promise<CustomProviderChatResult> {
  return new OpenAICompatibleAdapter(config, deps).chatCompletion(input);
}
