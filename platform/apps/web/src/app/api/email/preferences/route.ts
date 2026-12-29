import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { ensureEmailSeed, getUserEmailPreferences, updateUserEmailPreferences } from "@getlayers/email-core";

export const dynamic = "force-dynamic";

const schema = z.object({
  lifecycle: z.boolean().optional(),
  product_updates: z.boolean().optional(),
  billing_reminders: z.boolean().optional(),
  usage_digests: z.boolean().optional(),
  marketing: z.boolean().optional(),
  surveys: z.boolean().optional(),
  digest_frequency: z.enum(["daily", "weekly", "monthly", "never"]).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await ensureEmailSeed();
    const preferences = await getUserEmailPreferences(auth.userId);
    return jsonOk({ preferences, neverDisabled: ["transactional", "security"] });
  } catch (error) {
    return handleApiError(error);
  }
}

async function update(request: Request): Promise<Response> {
  try {
    const auth = await requireAuthContext();
    await ensureEmailSeed();
    const input = await readJson(request, schema);
    const preferences = await updateUserEmailPreferences({ userId: auth.userId, patch: input as unknown as Record<string, unknown> });
    return jsonOk({ preferences, neverDisabled: ["transactional", "security"] });
  } catch (error) {
    return handleApiError(error);
  }
}

export const PUT = update;
export const POST = update;
