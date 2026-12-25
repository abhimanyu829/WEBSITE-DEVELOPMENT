import { getStore, isDemoModeAllowed } from "@getlayers/db";
import { getSandboxProvider } from "@getlayers/sandbox";
import { jsonOk, handleApiError } from "@/lib/http";
import { isClerkConfigured } from "@/lib/auth";
import { razorpayConfigured } from "@/lib/services/billing";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    let database = "unconfigured";
    try {
      database = getStore().backend;
    } catch {
      database = "unconfigured";
    }
    const sandbox = await getSandboxProvider().health();
    return jsonOk({
      status: "ok",
      time: new Date().toISOString(),
      database,
      demoModeAllowed: isDemoModeAllowed(),
      clerkConfigured: isClerkConfigured(),
      razorpayConfigured: razorpayConfigured(),
      sandbox,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
