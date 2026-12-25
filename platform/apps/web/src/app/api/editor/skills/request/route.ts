import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { requestSkillApproval } from "@/features/skills/grants";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(2).max(500),
  instructions: z.string().trim().min(10).max(8000),
  permissions: z.array(z.string().trim().min(1).max(80)).max(50),
  dependencies: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const skill = await requestSkillApproval({ auth, key: input.key, name: input.name, description: input.description, instructions: input.instructions, permissions: input.permissions, ...(input.dependencies ? { dependencies: input.dependencies } : {}) });
    return jsonOk({ skill: { id: skill.id, key: skill.key, status: skill.status } }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
