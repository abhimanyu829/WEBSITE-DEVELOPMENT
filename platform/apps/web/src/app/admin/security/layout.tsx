import Link from "next/link";
import { notFound } from "next/navigation";
import { isAppError } from "@getlayers/shared";
import { isCurrentRequestTotpExempt, requireAdminTotpSession, requirePlatformAdminPage } from "@/lib/auth";

export const dynamic = "force-dynamic";

const SECURITY_NAV = [
  { href: "/admin/security", label: "Overview", exact: true },
  { href: "/admin/security/graph-runs", label: "Graph runs" },
  { href: "/admin/security/live-sessions", label: "Live sessions" },
  { href: "/admin/security/agent-sessions", label: "Agent sessions" },
  { href: "/admin/security/terminal", label: "Terminal inspector" },
  { href: "/admin/security/command-events", label: "Command events" },
  { href: "/admin/security/threat-detection", label: "Threat detection" },
  { href: "/admin/security/alerts", label: "Alerts" },
  { href: "/admin/security/incidents", label: "Incidents" },
  { href: "/admin/security/blocked-operations", label: "Blocked operations" },
  { href: "/admin/security/revocations", label: "Revocations" },
  { href: "/admin/security/policies", label: "Policies" },
  { href: "/admin/security/models", label: "Models" },
  { href: "/admin/security/tools", label: "Tools" },
  { href: "/admin/security/connectors", label: "Connectors" },
  { href: "/admin/security/audit", label: "Audit" },
  { href: "/admin/security/settings", label: "Settings" },
  { href: "/admin/security/admin-access-attempts", label: "Access attempts" },
];

export default async function AdminSecurityLayout({ children }: { children: React.ReactNode }) {
  await requirePlatformAdminPage();
  if (!(await isCurrentRequestTotpExempt())) {
    try {
      await requireAdminTotpSession();
    } catch (error) {
      if (isAppError(error) && error.code === "NOT_FOUND") notFound();
      throw error;
    }
  }
  return (
    <div style={{ display: "grid", gap: 18 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <span className="badge danger"><span className="dot" style={{ display: "inline-block", marginRight: 6 }} /> Security Operations Centre</span>
        {SECURITY_NAV.map((item) => (
          <Link key={item.href} href={item.href} className="btn btn-ghost btn-sm" style={{ fontSize: 11.5 }}>{item.label}</Link>
        ))}
      </div>
      {children}
    </div>
  );
}
