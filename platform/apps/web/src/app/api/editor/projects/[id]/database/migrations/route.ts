import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listWorkspaceMigrations, runWorkspaceMigration } from "@/features/editor-platform/database";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const migrationSchema = z.object({
  name: z.string().trim().min(1).max(64),
  sql: z.string().min(1).max(200_000),
  writeFile: z.boolean().optional(),
});

export async function GET(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:migrations:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const { id } = await ctx.params;
    return jsonOk({ migrations: await listWorkspaceMigrations(auth, id) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`editor:database:migrations:run:${auth.orgId}:${auth.userId}`, 20, 60_000);
    const { id } = await ctx.params;
    const input = await readJson(request, migrationSchema, 300_000);
    const result = await runWorkspaceMigration({
      auth,
      projectId: id,
      name: input.name,
      sql: input.sql,
      ...(input.writeFile !== undefined ? { writeFile: input.writeFile } : {}),
    });
    return jsonOk(result, result.applied ? 201 : 422);
  } catch (error) {
    return handleApiError(error);
  }
}
