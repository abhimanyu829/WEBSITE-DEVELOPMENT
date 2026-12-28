import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { createDatabaseConnection, listDatabaseConnections } from "@/features/editor-platform/database";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const connectionSchema = z.object({
  name: z.string().trim().min(2).max(100),
  provider: z.enum(["postgresql", "supabase", "mysql", "mongodb", "sqlite"]),
  environment: z.enum(["development", "test", "preview"]).optional(),
  connectionMetadata: z.record(z.string(), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
  credentials: z.string().trim().min(1).max(4000),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    return jsonOk({ connections: await listDatabaseConnections(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:create:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, connectionSchema);
    const connection = await createDatabaseConnection({
      auth,
      projectId: id,
      name: input.name,
      provider: input.provider,
      credentials: input.credentials,
      ...(input.environment !== undefined ? { environment: input.environment } : {}),
      ...(input.connectionMetadata !== undefined ? { connectionMetadata: input.connectionMetadata } : {}),
    });
    return jsonOk({ connection }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
