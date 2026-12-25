import { auth, currentUser } from "@clerk/nextjs/server";
import { isPlatformAdminEmail } from "@getlayers/admin-access";
import { handleApiError } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

async function primaryEmail(): Promise<string | null> {
  const user = await currentUser().catch(() => null);
  if (!user) return null;
  const primary = user.emailAddresses?.find((entry) => entry.id === user.primaryEmailAddressId)?.emailAddress;
  return primary ?? user.emailAddresses?.[0]?.emailAddress ?? null;
}

export async function GET() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return Response.json({ isPlatformAdmin: false, userId: null }, { headers: NO_STORE_HEADERS });
    }
    const rate = await checkRateLimit(`admin-whoami:${userId}`, 60, 60_000);
    if (!rate.allowed) {
      return Response.json({ isPlatformAdmin: false, userId }, { status: 429, headers: { ...NO_STORE_HEADERS, "Retry-After": String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))) } });
    }
    const email = await primaryEmail();
    return Response.json(
      { isPlatformAdmin: isPlatformAdminEmail(email), userId },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
