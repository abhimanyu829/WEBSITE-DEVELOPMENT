import { AppError } from "@getlayers/shared";

export function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Pre-flight token budget check. Rejects before any provider call when the
 * prompt + file context estimate exceeds the model's per-run allowance or the
 * optional org budget. Never truncates silently.
 */
export function assertWithinTokenBudget(input: { contextText: string; maxTokensPerRun: number; orgRemainingTokens?: number | undefined }): { estimatedInputTokens: number } {
  const estimatedInputTokens = estimateTokenCount(input.contextText);
  if (estimatedInputTokens > input.maxTokensPerRun) {
    throw new AppError(
      "VALIDATION_ERROR",
      `This request needs about ${estimatedInputTokens.toLocaleString()} tokens of context, above the model's ${input.maxTokensPerRun.toLocaleString()}-token budget. Shorten the prompt, archive extra files, or choose a larger model.`,
      413,
      { estimatedInputTokens, maxTokensPerRun: input.maxTokensPerRun },
    );
  }
  if (input.orgRemainingTokens !== undefined && estimatedInputTokens > input.orgRemainingTokens) {
    throw new AppError(
      "ENTITLEMENT_REQUIRED",
      "This workspace has reached its monthly AI token budget. Upgrade your plan or wait for the next billing period.",
      402,
      { estimatedInputTokens, orgRemainingTokens: input.orgRemainingTokens },
    );
  }
  return { estimatedInputTokens };
}
