import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { createAdminPromptDraft, listAdminPrompts, previewStudioPrompt, publishAdminPromptVersion } from "@/features/phase36/admin-services";

export const dynamic = "force-dynamic";

const promptTypes = ["system", "task", "agent", "skill", "guardrail"] as const;

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    key: z.string().trim().min(2).max(120),
    name: z.string().trim().min(2).max(160),
    type: z.enum(promptTypes),
    description: z.string().trim().max(1000).optional(),
    tier: z.enum(["standard", "premium"]).optional(),
    requiredFeatureKey: z.string().trim().min(1).max(120).nullable().optional(),
    ownerAgentKey: z.string().trim().min(1).max(80).nullable().optional(),
    ownerSkillKey: z.string().trim().min(1).max(120).nullable().optional(),
    template: z.string().min(1).max(20000),
    variables: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    toolAllowlist: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("publish"),
    promptKey: z.string().trim().min(2).max(120),
    versionId: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(4).max(400),
  }),
  z.object({
    action: z.literal("render"),
    promptKey: z.string().trim().min(2).max(120),
    variables: z.record(z.string(), z.string()).optional(),
    userInput: z.string().max(8000).optional(),
    agentKey: z.string().trim().min(1).max(80).optional(),
    skillKey: z.string().trim().min(1).max(120).optional(),
  }),
]);

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const result = await listAdminPrompts(auth);
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const input = await readJson(request, schema);
    if (input.action === "create") {
      const version = await createAdminPromptDraft(auth, input as Parameters<typeof createAdminPromptDraft>[1]);
      return jsonOk({ version, prompt: version }, 201);
    }
    if (input.action === "publish") {
      const published = await publishAdminPromptVersion(auth, input);
      return jsonOk({ published, prompt: published });
    }
    const rendered = await previewStudioPrompt(auth, {
      promptKey: input.promptKey,
      ...(input.variables ? { variables: input.variables } : {}),
      ...(input.userInput ? { userInput: input.userInput } : {}),
      ...(input.agentKey ? { agentKey: input.agentKey } : {}),
      ...(input.skillKey ? { skillKey: input.skillKey } : {}),
    } as Parameters<typeof previewStudioPrompt>[1]);
    return jsonOk(rendered);
  } catch (error) {
    return handleApiError(error);
  }
}
