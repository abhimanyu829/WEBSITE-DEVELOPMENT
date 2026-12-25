import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { registerManagedDomain } from "@/features/domains/domains";

export const dynamic = "force-dynamic";

const schema = z.object({
  domain: z.string().trim().min(4).max(253),
  registrarKey: z.string().trim().max(60).nullable().optional(),
  years: z.number().int().min(1).max(10).optional(),
  contact: z.record(z.string(), z.string()).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`domains:register:${auth.orgId}`, 5, 60_000);
    const input = await readJson(request, schema);
    const result = await registerManagedDomain({
      auth,
      domain: input.domain,
      ...(input.registrarKey !== undefined ? { registrarKey: input.registrarKey } : {}),
      ...(input.years !== undefined ? { years: input.years } : {}),
      ...(input.contact !== undefined ? { contact: input.contact } : {}),
    });
    return jsonOk(result, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
