import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { activateDemoPlan } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

const schema = z.object({
  plan: z.enum(["pro", "enterprise"]),
  billingOption: z.enum(["monthly", "yearly", "lifetime"]),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const org = await activateDemoPlan(auth, input.plan, input.billingOption);
    return jsonOk({ org, plan: org.plan, plan_status: org.plan_status, demo: true });
  } catch (error) {
    return handleApiError(error);
  }
}
