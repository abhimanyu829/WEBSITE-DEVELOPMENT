import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { deleteHarnessMemory, listHarnessMemory, saveHarnessMemory } from "@/features/harness/memory";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const memorySchema = z.object({
  layer: z.enum(["active", "project", "history", "preference"]),
  memoryKey: z.string().trim().min(1).max(120),
  content: z.record(z.string(), z.unknown()),
  importance: z.number().int().min(1).max(10).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:memory:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    const layer = new URL(request.url).searchParams.get("layer");
    const layers = layer === "active" || layer === "project" || layer === "history" || layer === "preference" ? ([layer] as Array<"active" | "project" | "history" | "preference">) : undefined;
    const memory = await listHarnessMemory({ auth, projectId: id, ...(layers ? { layers } : {}) });
    return jsonOk({ memory });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:memory:save:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, memorySchema);
    const entry = await saveHarnessMemory({
      auth,
      projectId: id,
      layer: input.layer,
      memoryKey: input.memoryKey,
      content: input.content,
      ...(input.importance !== undefined ? { importance: input.importance } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    });
    return jsonOk({ entry }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:memory:delete:${auth.orgId}:${auth.userId}`, 60, 60_000);
    const { id } = await ctx.params;
    const memoryId = new URL(request.url).searchParams.get("id");
    if (!memoryId) return jsonOk({ deleted: false }, 400);
    await deleteHarnessMemory({ auth, projectId: id, memoryId });
    return jsonOk({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
