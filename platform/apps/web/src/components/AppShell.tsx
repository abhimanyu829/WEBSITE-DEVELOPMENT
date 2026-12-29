"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import {
  Activity,
  Cable,
  Cpu,
  Gift,
  GitBranch,
  Globe,
  LayoutDashboard,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptIndianRupee,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { LogoMark } from "./Logo";
import { PlatformAdminOnly } from "./platform-admin-only";

const navItems = [
  { href: "/dashboard", label: "Projects", icon: LayoutDashboard, exact: true },
  { href: "/dashboard/billing", label: "Billing", icon: ReceiptIndianRupee },
  { href: "/dashboard/billing-profile", label: "Billing profile", icon: Settings2 },
  { href: "/dashboard/invoices", label: "Invoices", icon: ReceiptIndianRupee },
  { href: "/dashboard/credits", label: "Credits", icon: Wallet },
  { href: "/dashboard/rewards", label: "Rewards", icon: Gift },
  { href: "/dashboard/referrals", label: "Referrals", icon: Users },
  { href: "/dashboard/integrations", label: "Integrations", icon: Cable },
  { href: "/dashboard/deployments", label: "Deployments", icon: GitBranch },
  { href: "/dashboard/domains", label: "Domains", icon: Globe },
  { href: "/dashboard/activity", label: "Activity", icon: Activity },
  { href: "/dashboard/notifications", label: "Notifications", icon: MessageSquare },
  { href: "/dashboard/settings/email", label: "Email preferences", icon: MessageSquare },
  { href: "/dashboard/mcp", label: "MCP", icon: Cpu },
  { href: "/dashboard/team", label: "Team", icon: Users },
  { href: "/dashboard/support", label: "Support", icon: MessageSquare },
  { href: "/dashboard/settings", label: "Settings", icon: Settings2 },
];

const COLLAPSED_KEY = "abhihideveloper-sidebar-collapsed";

export function AppShell({
  clerkEnabled,
  user,
  org,
  children,
}: {
  clerkEnabled: boolean;
  user: { displayName: string; email: string; isAdmin: boolean; isDemo: boolean };
  org: { name: string; plan: string };
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSED_KEY) === "1");
    } catch {
      // localStorage unavailable
    }
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.body.style.overflow = mobileOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  function toggleCollapsed() {
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // localStorage unavailable
      }
      return next;
    });
  }

  const isActive = (href: string, exact?: boolean) => (exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));

  return (
    <div className="app-shell" data-collapsed={collapsed ? "true" : "false"} data-mobile-open={mobileOpen ? "true" : "false"}>
      {mobileOpen && <div className="app-sidebar-backdrop" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
      <aside className="app-sidebar" aria-label="Dashboard sidebar">
        <div className="app-sidebar-head">
          <Link href="/dashboard" className="app-sidebar-brand" title="ABHIBHIDEVELOPER Studio">
            <span className="logo-box">
              <LogoMark size={20} />
            </span>
            <span className="app-sidebar-label" style={{ fontWeight: 700, letterSpacing: "0.01em", fontSize: 12 }}>ABHIBHIDEVELOPER</span>
          </Link>
          <button type="button" className="app-sidebar-collapse" onClick={toggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
          <button type="button" className="app-sidebar-mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close sidebar">
            <X size={16} />
          </button>
        </div>
        <nav className="app-sidebar-nav" aria-label="Dashboard navigation">
          <span className="app-sidebar-section-label nav-label">Workspace</span>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href, item.exact);
            return (
              <Link key={item.href} href={item.href} className={`app-sidebar-link ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} title={item.label}>
                <Icon size={16} />
                <span className="app-sidebar-label">{item.label}</span>
              </Link>
            );
          })}
          {user.isAdmin && (
            <PlatformAdminOnly>
              <Link href="/admin" className={`app-sidebar-link ${pathname.startsWith("/admin") ? "active" : ""}`} title="Admin">
                <ShieldAlert size={16} />
                <span className="app-sidebar-label">Admin</span>
              </Link>
            </PlatformAdminOnly>
          )}
        </nav>
        <div className="app-sidebar-foot">
          <span className={`badge ${org.plan === "free" ? "" : org.plan === "pro" ? "info" : "warn"} app-sidebar-label`} style={{ alignSelf: "flex-start" }}>
            {org.plan === "free" ? "Free plan" : org.plan === "pro" ? "Pro plan" : "Full Stack"}
          </span>
        </div>
      </aside>

      <div className="app-shell-main">
        <header className="app-topbar">
          <div className="app-topbar-left">
            <button type="button" className="app-mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Open sidebar menu">
              <Menu size={19} />
            </button>
            <Link href="/dashboard" className="app-brand">
              <span className="logo-box">
                <LogoMark size={20} />
              </span>
              <span style={{ fontWeight: 700, letterSpacing: "0.01em", fontSize: 14 }}>ABHIBHIDEVELOPER <span style={{ color: "var(--faint)", fontWeight: 400 }}>Studio</span></span>
            </Link>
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
        <main className="app-main">{children}</main>
      </div>
    </div>
  );
}
