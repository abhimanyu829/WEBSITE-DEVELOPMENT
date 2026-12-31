import type { Metadata } from "next";
import Link from "next/link";
import { getAdminTotpStatus } from "@getlayers/admin-totp";
import { requirePlatformAdminPage } from "@/lib/auth";
import { totpSessionTokenFromCookies } from "@/lib/admin-totp-http";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - TOTP status" };

export default async function AdminTotpStatusPage() {
  const auth = await requirePlatformAdminPage();
  const token = await totpSessionTokenFromCookies();
  const status = await getAdminTotpStatus(auth.email, { sessionToken: token });

  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Admin TOTP status</h1>
          <p>Current enrollment and single-device status. No secret, recovery code or session token is displayed.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/security/totp-events" className="btn btn-ghost btn-sm">TOTP events</Link>
          <Link href="/admin/security/recovery" className="btn btn-ghost btn-sm">Recovery</Link>
        </div>
      </div>
      <section className="glass-card">
        <div style={{ display: "grid", gap: 10 }}>
          <div><span className="muted">Enrollment active:</span> <span className={`badge ${status.isActive ? "success" : "warn"}`}>{status.isActive ? "active" : "none"}</span></div>
          <div><span className="muted">Enrollment email:</span> <span className="mono">{status.enrollmentEmail ?? "-"}</span></div>
          <div><span className="muted">Device registered:</span> <span className="mono">{status.deviceRegisteredAt ?? "-"}</span></div>
          <div><span className="muted">Recovery codes remaining:</span> <b>{status.recoveryCodesRemaining}</b></div>
          <div><span className="muted">Active session absolute expiry:</span> <span className="mono">{status.activeSessionExpiresAt ?? "-"}</span></div>
          <div><span className="muted">Encryption key configured:</span> <span className={`badge ${status.encryptionKeyConfigured ? "success" : "danger"}`}>{status.encryptionKeyConfigured ? "yes" : "no"}</span></div>
        </div>
      </section>
    </>
  );
}
