import { requireAdminTotpSession } from "@/lib/auth";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { decideSkillApproval, patchAgentSkill } from "@/features/skills/grants";
import { requireSecurityPermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("decide"), decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(4).max(500) }),
  z.object({ action: z.literal("update"), active: z.boolean().optional(), name: z.string().trim().min(2).max(120).optional(), description: z.string().trim().max(500).optional(), reason: z.string().trim().min(4).max(300) }),
]);
type Ctx = { params: Promise<{ skillId: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    await requireSecurityPermission("security.policy.manage");
    const { skillId } = await ctx.params;
    const input = await readJson(request, schema);
    if (input.action === "decide") {
      const skill = await decideSkillApproval({ auth, skillId, decision: input.decision, reason: input.reason });
      return jsonOk({ skill });
    }
    const skill = await patchAgentSkill({ auth, skillId, patch: { ...(input.active !== undefined ? { active: input.active } : {}), ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}) }, reason: input.reason });
    return jsonOk({ skill });
  } catch (error) {
    return handleApiError(error);
  }
}
