import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { isAppError } from "@getlayers/shared";
import { getAuthContext } from "@/lib/auth";
import { getBillingProfileForOrg } from "@/features/billing/profile";
import { BillingProfileForm } from "@/components/dashboard/BillingProfileForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Billing profile" };

export default async function BillingProfilePage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  let auth;
  try {
    auth = await getAuthContext();
  } catch (error) {
    if (isAppError(error) && error.code === "UNAUTHENTICATED") redirect("/sign-in");
    throw error;
  }
  const params = await searchParams;
  const status = await getBillingProfileForOrg(auth.orgId);
  const profile = status.profile;
  return (
    <>
      <div className="dash-title-row">
        <div>
          <span className="eyebrow-pill">Billing profile</span>
          <h1>Billing details & email verification.</h1>
          <p className="muted" style={{ margin: "10px 0 0", maxWidth: 660 }}>
            Payments require a complete billing profile and a verified billing email. These details are printed on every GST invoice and never written to application logs.
          </p>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Link href="/dashboard/invoices" className="btn btn-ghost">
            Invoices <ArrowUpRight size={15} />
          </Link>
          <Link href="/dashboard/billing" className="btn btn-ghost">
            Billing & plans <ArrowUpRight size={15} />
          </Link>
        </div>
      </div>

      <div className="alert info" style={{ marginBottom: 20 }}>
        <ShieldCheck size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
        <span>
          <strong>Pre-payment gate.</strong> Checkout stays blocked with <code>BILLING_PROFILE_MISSING</code>, <code>BILLING_PROFILE_INCOMPLETE</code>, <code>BILLING_EMAIL_UNVERIFIED</code> or <code>BILLING_PHONE_UNVERIFIED</code> until this profile is complete and both email and mobile OTP are verified.
        </span>
      </div>

      <BillingProfileForm
        initial={{
          full_name: profile?.fullName ?? "",
          billing_email: profile?.billingEmail ?? auth.email ?? "",
          company: profile?.company ?? "",
          gstin: profile?.taxId ?? "",
          street: profile?.street ?? "",
          city: profile?.city ?? "",
          state: profile?.state ?? "",
          state_code: profile?.stateCode ?? "",
          postal_code: profile?.postalCode ?? "",
          country: profile?.country ?? "IN",
          phone: profile?.phone ?? "",
        }}
        initialComplete={status.complete}
        initialVerified={status.verified}
        initialPhoneVerified={status.phoneVerified}
        missingFields={status.missingFields}
        reason={params.reason}
      />
    </>
  );
}
