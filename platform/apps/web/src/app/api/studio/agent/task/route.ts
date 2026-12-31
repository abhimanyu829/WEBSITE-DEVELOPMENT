import { POST as chatPOST } from "../../chat/route";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Alias for clients that address the engine task endpoint directly.
// It uses the same authenticated, quota-enforced chat BFF pipeline.
export async function POST(request: Request): Promise<Response> {
  return chatPOST(request);
}
