import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getStore } from "@getlayers/db";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { SupportPanel } from "@/components/SupportPanel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Support" };

export default async function SupportPage() {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const [tickets, org] = await Promise.all([getStore().listSupportTickets(auth.orgId, 50), getStore().requireOrg(auth.orgId)]);
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Support · {org.name}</span>
          <h1>How can we help?</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 620 }}>
            Create a ticket for editor, billing, deployment or MCP issues. Platform admins see your ticket with workspace context; check the public{" "}
            <a href="/status" style={{ textDecoration: "underline" }}>status page</a> for outages first.
          </p>
        </div>
      </div>
      <SupportPanel initialTickets={tickets} />
    </>
  );
}
