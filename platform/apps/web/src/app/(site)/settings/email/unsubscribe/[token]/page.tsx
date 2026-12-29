import type { Metadata } from "next";
import { verifyUnsubscribeToken } from "@getlayers/email-core";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Unsubscribe" };
type Props = { params: Promise<{ token: string }> };

export default async function UnsubscribeLandingPage({ params }: Props) {
  const { token } = await params;
  const verified = verifyUnsubscribeToken(token);
  return (
    <main style={{ maxWidth: 600, margin: "64px auto", padding: "0 20px", fontFamily: "system-ui, sans-serif" }}>
      <div className="glass-card" style={{ padding: 28 }}>
        <h1 style={{ marginTop: 0 }}>{verified ? "Unsubscribe from marketing emails" : "Invalid unsubscribe link"}</h1>
        {verified ? (
          <>
            <p>This link will unsubscribe this address from marketing, promotional and optional lifecycle emails. Critical account, security, billing and transactional emails will still be delivered.</p>
            <form method="post" action={`/api/email/unsubscribe/${encodeURIComponent(token)}`}>
              <input type="hidden" name="List-Unsubscribe" value="One-Click" />
              <button type="submit" className="btn btn-primary">Unsubscribe now</button>
            </form>
          </>
        ) : (
          <p>The unsubscribe token is invalid, expired or was tampered with. Open the unsubscribe link from your latest email or update your preferences in the dashboard.</p>
        )}
        <p style={{ marginTop: 18 }}>
          <a href="/dashboard/settings/email">Manage all email preferences</a>
        </p>
      </div>
    </main>
  );
}
