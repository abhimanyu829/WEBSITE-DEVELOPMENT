"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  BadgeIndianRupee,
  Box,
  Cable,
  CalendarClock,
  ClipboardCheck,
  Cpu,
  Flag,
  Gift,
  GitBranch,
  Globe,
  Layers,
  LayoutDashboard,
  Mail,
  ListTree,
  MessageSquare,
  Network,
  ReceiptIndianRupee,
  ScrollText,
  Server,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Tags,
  TicketPercent,
  ToggleLeft,
  Users,
  Wallet,
} from "lucide-react";
import { LogoMark } from "../Logo";
import { SecurityAlertIndicator } from "./SecurityAlertIndicator";

const navGroups = [
  {
    label: "Control plane",
    items: [
      { href: "/admin", label: "Overview", icon: LayoutDashboard, exact: true },
      { href: "/admin/templates", label: "Templates", icon: Layers },
      { href: "/admin/models", label: "AI Models", icon: Cpu },
      { href: "/admin/orgs", label: "Organizations", icon: Users },
      { href: "/admin/billing", label: "Billing", icon: ReceiptIndianRupee },
      { href: "/admin/invoices", label: "Invoices", icon: ReceiptIndianRupee },
      { href: "/admin/settings/billing", label: "Company billing", icon: Settings2 },
      { href: "/admin/analytics", label: "Analytics", icon: Activity },
      { href: "/admin/audit", label: "Audit logs", icon: Activity },
      { href: "/admin/support", label: "Support", icon: MessageSquare },
      { href: "/admin/sandboxes", label: "Sandboxes", icon: Box },
      { href: "/admin/providers", label: "Providers", icon: Globe },
      { href: "/admin/email", label: "Email control plane", icon: Mail },
      { href: "/admin/flags", label: "Feature flags", icon: Flag },
    ],
  },
  {
    label: "Monetization & policy",
    items: [
      { href: "/admin/plans", label: "Plans & policies", icon: Wallet },
      { href: "/admin/subscriptions", label: "Subscriptions", icon: BadgeIndianRupee },
      { href: "/admin/features", label: "Features", icon: ToggleLeft },
      { href: "/admin/coupons", label: "Coupons", icon: TicketPercent },
      { href: "/admin/referrals", label: "Referrals", icon: Gift },
      { href: "/admin/pricing", label: "Model pricing", icon: Tags },
      { href: "/admin/users", label: "Users & credits", icon: Users },
      { href: "/admin/approvals", label: "Approvals", icon: ClipboardCheck },
    ],
  },
  {
    label: "AI runtime & security",
    items: [
      { href: "/admin/security", label: "Security operations", icon: ShieldAlert },
      { href: "/admin/security/admin-access-attempts", label: "Admin access attempts", icon: ShieldAlert },
      { href: "/admin/security/graph-runs", label: "Graph runs", icon: Activity },
      { href: "/admin/agents", label: "Agent registry", icon: Cpu, exact: true },
      { href: "/admin/agents/terminal-policies", label: "Terminal policies", icon: ScrollText },
      { href: "/admin/agents/network-policies", label: "Network egress", icon: Network },
      { href: "/admin/skills", label: "Skills registry", icon: Sparkles },
      { href: "/admin/prompts", label: "Prompt library", icon: ScrollText },
      { href: "/admin/agents/skills", label: "Legacy agent skills", icon: Sparkles },
      { href: "/admin/models/routing", label: "Model routing", icon: Cpu },
      { href: "/admin/models/providers", label: "Model providers", icon: Cpu },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/admin/connectors", label: "Connectors", icon: Cable, exact: true },
      { href: "/admin/connectors/plan-policies", label: "Connector plans", icon: Cable },
      { href: "/admin/connectors/catalog", label: "Connector catalog", icon: Cable },
      { href: "/admin/connectors/custom", label: "Custom connectors", icon: Cable },
      { href: "/admin/connectors/mcp", label: "MCP registry", icon: Cable },
      { href: "/admin/infrastructure", label: "Infrastructure", icon: Server },
      { href: "/admin/deployment/targets", label: "Deployment targets", icon: Layers },
      { href: "/admin/deployment/sandbox-providers", label: "Sandbox providers", icon: Box },
      { href: "/admin/deployment/servers", label: "Deployment servers", icon: Server },
      { href: "/admin/deployment/load-balancing", label: "Load balancing", icon: Network },
      { href: "/admin/deployments", label: "Deployments", icon: GitBranch },
      { href: "/admin/domains", label: "Domains", icon: Globe },
      { href: "/admin/domains/subdomains", label: "Subdomains", icon: Globe },
      { href: "/admin/domains/cloudflare-tunnels", label: "Cloudflare tunnels", icon: Globe },
      { href: "/admin/finance", label: "Finance", icon: ReceiptIndianRupee },
      { href: "/admin/interventions", label: "Interventions", icon: ListTree },
      { href: "/admin/settings", label: "Settings", icon: Settings2, exact: true },
      { href: "/admin/settings/editor", label: "Editor settings", icon: Settings2 },
      { href: "/admin/maintenance", label: "Maintenance", icon: CalendarClock },
    ],
  },
];

const nav = navGroups.flatMap((group) => group.items);

export function AdminShell({ children, adminName, isDemo }: { children: React.ReactNode; adminName: string; isDemo: boolean }) {
  const pathname = usePathname();
  const isActive = (href: string, exact?: boolean) => (exact ? pathname === href : pathname.startsWith(href));
  return (
    <div className="admin-layout">
      <aside className="admin-sidebar">
        <Link href="/admin" className="admin-side-brand">
          <span className="logo-box">
            <LogoMark size={19} />
          </span>
          <span style={{ fontWeight: 700, letterSpacing: "0.01em", fontSize: 13 }}>ABHIBHIDEVELOPER <span style={{ color: "var(--faint)", fontWeight: 400 }}>Admin</span></span>
        </Link>

        <nav className="admin-nav" aria-label="Admin navigation">
          {navGroups.map((group) => (
            <div key={group.label} style={{ display: "grid", gap: 3 }}>
              <span className="nav-label">{group.label}</span>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <Link key={item.href} href={item.href} className={isActive(item.href, item.exact) ? "active" : ""}>
                    <Icon size={16} />
                    {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-foot">
          <div className="quick-tile" style={{ padding: 13 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
              <ShieldCheck size={14} style={{ color: "var(--success)" }} />
              <strong style={{ fontSize: 12.5 }}>{adminName}</strong>
            </div>
            <span>{isDemo ? "Local demo admin · every action is audited" : "Platform admin · every action is audited"}</span>
          </div>
          <Link href="/dashboard" className="btn btn-ghost btn-sm btn-block">
            <Settings2 size={14} /> User dashboard
          </Link>
          <Link href="/" className="btn btn-ghost btn-sm btn-block">
            <Globe size={14} /> View public site <ArrowUpRight size={13} />
          </Link>
        </div>
      </aside>

      <div style={{ minWidth: 0 }}>
        <div className="admin-mobile-top" aria-label="Admin navigation">
          {nav.map((item) => (
            <Link key={item.href} href={item.href} className={isActive(item.href, item.exact) ? "active" : ""}>
              {item.label}
            </Link>
          ))}
          <Link href="/dashboard">Dashboard</Link>
        </div>
        <main className="admin-main">
          <SecurityAlertIndicator />
          {children}
        </main>
      </div>
    </div>
  );
}
