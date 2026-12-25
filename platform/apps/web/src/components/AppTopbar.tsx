"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import { ArrowUpRight, ShieldCheck, Sparkles } from "lucide-react";
import { LogoMark } from "./Logo";
import { PlatformAdminOnly } from "./platform-admin-only";

const navItems = [
  { href: "/dashboard", label: "Projects", exact: true },
  { href: "/dashboard/billing", label: "Billing" },
  { href: "/dashboard/credits", label: "Credits" },
  { href: "/dashboard/rewards", label: "Rewards" },
  { href: "/dashboard/referrals", label: "Referrals" },
  { href: "/dashboard/integrations", label: "Integrations" },
  { href: "/dashboard/deployments", label: "Deployments" },
  { href: "/dashboard/domains", label: "Domains" },
  { href: "/dashboard/activity", label: "Activity" },
  { href: "/dashboard/notifications", label: "Notifications" },
  { href: "/dashboard/mcp", label: "MCP" },
  { href: "/dashboard/team", label: "Team" },
  { href: "/dashboard/support", label: "Support" },
  { href: "/dashboard/settings", label: "Settings" },
];

export function AppTopbar({
  clerkEnabled,
  user,
  org,
}: {
  clerkEnabled: boolean;
  user: { displayName: string; email: string; isAdmin: boolean; isDemo: boolean };
  org: { name: string; plan: string };
}) {
  const pathname = usePathname();
  return (
    <header className="app-topbar">
      <div className="app-topbar-left">
        <Link href="/dashboard" className="app-brand">
          <span className="logo-box">
            <LogoMark size={20} />
          </span>
          <span style={{ fontWeight: 700, letterSpacing: "0.01em", fontSize: 14 }}>ABHIBHIDEVELOPER <span style={{ color: "var(--faint)", fontWeight: 400 }}>Studio</span></span>
        </Link>
        <nav className="app-nav" aria-label="Dashboard navigation">
          {navItems.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
            return (
              <Link key={item.href} href={item.href} className={active ? "active" : ""}>
                {item.label}
              </Link>
            );
          })}
          {user.isAdmin && (
            <PlatformAdminOnly>
              <Link href="/admin" className={pathname.startsWith("/admin") ? "active" : ""}>
                Admin
              </Link>
            </PlatformAdminOnly>
          )}
        </nav>
      </div>
      <div className="app-topbar-right">
        <span className={`badge ${org.plan === "free" ? "" : org.plan === "pro" ? "info" : "warn"}`} style={{ height: 30, padding: "0 12px" }}>
          {org.plan === "free" ? "Free plan" : org.plan === "pro" ? "Pro plan" : "Full Stack"}
        </span>
        <Link href="/templates" className="btn btn-primary btn-sm studio-hide-sm">
          <Sparkles size={14} /> New project
        </Link>
        {clerkEnabled ? (
          <>
            <OrganizationSwitcher hidePersonal afterSelectOrganizationUrl="/dashboard" />
            <UserButton />
          </>
        ) : (
          <>
            <span className="badge success studio-hide-sm" title="Local demo mode">
              <ShieldCheck size={12} /> Demo
            </span>
            <Link href="/dashboard/settings" className="btn btn-ghost btn-icon" aria-label="Workspace settings">
              <span style={{ fontSize: 12, fontWeight: 600 }}>{user.displayName.slice(0, 2).toUpperCase()}</span>
            </Link>
          </>
        )}
      </div>
    </header>
  );
}
