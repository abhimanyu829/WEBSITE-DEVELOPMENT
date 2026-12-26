import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requestTerminalExecution } from "@/features/terminal/terminal";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const schema = z.object({
  editorSessionId: z.string().trim().min(1).max(120),
  workspaceId: z.string().trim().min(1).max(120),
  projectId: z.string().trim().min(1).max(120),
  agentRunId: z.string().trim().max(120).nullable().optional(),
  operationCategory: z.enum(["install", "build", "test", "lint", "typecheck", "run_tests", "migration_dry_run", "schema_validate", "audit", "update", "dev_server"]),
  executable: z.string().trim().min(1).max(80),
  args: z.array(z.string().max(2000)).max(100),
  cwd: z.string().trim().min(1).max(240),
  envProfile: z.string().trim().max(60).optional(),
  policyProfile: z.string().trim().min(1).max(80),
  resourceBudget: z.record(z.string(), z.unknown()).optional(),
  timeoutMs: z.number().int().min(1000).max(600000).optional(),
  requiredPermissions: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  policyVersion: z.number().int().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`terminal-req:${auth.orgId}:${auth.userId}`, 30, 60_000, "Too many terminal requests. Wait a moment and try again.");
    const raw = await readJson(request, schema);
    const result = await requestTerminalExecution({ auth, rawRequest: { ...raw, envProfile: raw.envProfile ?? "sandbox" } });
    return jsonOk({ request: result }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
