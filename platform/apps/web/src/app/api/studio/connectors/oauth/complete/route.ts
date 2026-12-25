import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { completeStudioOAuthConnect } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  state: z.string().trim().min(1).max(300),
  serviceKey: z.string().trim().min(1).max(80),
  alias: z.string().trim().min(1).max(80),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const consumed = await completeStudioOAuthConnect(auth, input);
    return jsonOk({ state: consumed });
  } catch (error) {
    return handleApiError(error);
  }
}
