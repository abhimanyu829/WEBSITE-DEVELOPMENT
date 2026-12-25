import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  subject: z.string().trim().min(4).max(120),
  body: z.string().trim().min(10).max(4000),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const tickets = await getStore().listSupportTickets(auth.orgId, 100);
    return jsonOk({ tickets });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`support:tickets:${auth.userId}`, 5, 60 * 60 * 1000);
    const input = await readJson(request, createSchema);
    const ticket = await getStore().createSupportTicket({
      orgId: auth.orgId,
      userId: auth.userId,
      subject: input.subject,
      body: input.body,
      ...(input.priority ? { priority: input.priority } : {}),
    });
    return jsonOk({ ticket }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
