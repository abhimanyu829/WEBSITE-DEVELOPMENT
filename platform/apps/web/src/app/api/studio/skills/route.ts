import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { listStudioAvailableSkills, listStudioSessionSkills, pinStudioSkill } from "@/features/phase36/admin-services";

export const dynamic = "force-dynamic";

const schema = z.object({
  sessionId: z.string().trim().min(1).max(120),
  skillKey: z.string().trim().min(2).max(80),
  versionId: z.string().trim().min(1).max(120).nullable().optional(),
});

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    if (url.searchParams.get("available") === "1") {
      return jsonOk({ skills: await listStudioAvailableSkills() });
    }
    const sessionId = url.searchParams.get("sessionId");
    if (!sessionId) return jsonOk({ skills: [] });
    const skills = await listStudioSessionSkills(auth, sessionId);
    return jsonOk({ skills });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const pin = await pinStudioSkill(auth, {
      sessionId: input.sessionId,
      skillKey: input.skillKey,
      versionId: input.versionId ?? null,
    });
    return jsonOk({ pin, pinned: true }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
