import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { testStudioConnectorAccount } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

const schema = z.object({
  accountId: z.string().trim().min(1).max(120),
});

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const account = await testStudioConnectorAccount(auth, { accountId: input.accountId });
    return jsonOk({ account });
  } catch (error) {
    return handleApiError(error);
  }
}
