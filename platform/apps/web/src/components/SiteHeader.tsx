"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  CreditCard,
  FileText,
  Heart,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Menu,
  MessageSquare,
  Search,
  Sparkles,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { LogoMark } from "./Logo";
import { PlatformAdminOnly } from "./platform-admin-only";

const menuLinks = [
  { href: "/templates", label: "Library" },
  { href: "/tools", label: "Tools" },
  { href: "/pricing", label: "Pricing" },
  { href: "/docs", label: "Docs" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

const primaryNavLinks = [
  { href: "/templates", label: "Library" },
  { href: "/tools", label: "Tools" },
  { href: "/pricing", label: "Pricing" },
  { href: "/docs", label: "Docs" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
];

function FigmaPillIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 38 57" fill="none" aria-hidden="true" className="nav-figma-svg">
      <path d="M19 28.5A9.5 9.5 0 1 1 28.5 19 9.5 9.5 0 0 1 19 28.5Z" fill="#1ABCFE" />
      <path d="M9.5 47.5A9.5 9.5 0 0 1 19 38v9.5a9.5 9.5 0 0 1-9.5 0Z" fill="#0ACF83" />
      <path d="M19 0v19h9.5a9.5 9.5 0 1 0 0-19H19Z" fill="#FF7262" />
      <path d="M0 9.5A9.5 9.5 0 0 0 9.5 19H19V0H9.5A9.5 9.5 0 0 0 0 9.5Z" fill="#F24E1E" />
      <path d="M0 28.5A9.5 9.5 0 0 0 9.5 38H19V19H9.5A9.5 9.5 0 0 0 0 28.5Z" fill="#A259FF" />
    </svg>
  );
}

const libraryTiles = [
  { href: "/templates", title: "Templates", desc: "Full cinematic sites", icon: LayoutGrid, hue: "linear-gradient(135deg,#1c2b6b,#4f7dff)" },
  { href: "/templates?category=Portfolio", title: "Portfolios", desc: "Personal & studio work", icon: Layers, hue: "linear-gradient(135deg,#52261f,#d26a3f)" },
  { href: "/templates?category=SaaS", title: "SaaS", desc: "Product landing pages", icon: Box, hue: "linear-gradient(135deg,#193a2b,#9dffb0)" },
  { href: "/templates?category=E-commerce", title: "E-commerce", desc: "Storefronts & drops", icon: ImageIcon, hue: "linear-gradient(135deg,#301b50,#b06cff)" },
  { href: "/templates?category=Agency / Studio", title: "Studios", desc: "Agency & creative", icon: Sparkles, hue: "linear-gradient(135deg,#3b2e12,#f2c86b)" },
];

export function SiteHeader({
  clerkEnabled,
  user,
}: {
  clerkEnabled: boolean;
  user: { displayName: string; plan: string; isAdmin: boolean; isDemo: boolean };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (event.key === "/" && !typing) {
        event.preventDefault();
        inputRef.current?.focus();
      }
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const q = query.trim();
    router.push(q ? `/templates?search=${encodeURIComponent(q)}` : "/templates");
  }

  return (
    <>
      <header className="topbar topbar-pills">
        <Link href="/" className="logo-btn" aria-label="ABHIBHIDEVELOPER home">
          <LogoMark size={26} />
        </Link>

        <form className={`search-pill${query ? " has-query" : ""}`} onSubmit={submitSearch}>
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search library…"
            aria-label="Search templates"
          />
          <span className="kbd">/</span>
        </form>

        <nav className="nav-pill-group nav-pill-links" aria-label="Primary navigation">
          {primaryNavLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`nav-pill-link${pathname === item.href ? " active" : ""}`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <Link href="/dashboard" className="nav-pill-group nav-pill-studio">
          <Box size={15} aria-hidden="true" />
          <span>Studio</span>
          <span className="nav-new-badge">New</span>
        </Link>

        <div className="nav-pill-group nav-pill-integrations">
          <Link href="/mcp" className={`nav-pill-link${pathname === "/mcp" ? " active" : ""}`}>
            <Sparkles size={14} aria-hidden="true" />
            <span>MCP</span>
          </Link>
          <Link href="/figma" className={`nav-pill-link${pathname === "/figma" ? " active" : ""}`}>
            <FigmaPillIcon />
            <span>Figma</span>
          </Link>
        </div>

        {clerkEnabled && !user.isDemo ? (
          <div className="nav-pill-group" style={{ gap: 8, padding: "0 10px" }}>
            <UserButton />
            <Link href="/dashboard" className="nav-pill-link active" style={{ height: 32, padding: "0 10px", fontSize: 13 }}>
              Signed in
            </Link>
          </div>
        ) : clerkEnabled ? (
          <Link href="/sign-in" className="nav-pill-group nav-pill-link" style={{ padding: "0 14px" }}>
            Sign in
          </Link>
        ) : null}

        <button type="button" className="icon-btn nav-menu-btn" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)}>
          {open ? <X size={20} /> : <Menu size={20} />}
        </button>
      </header>

      {open && (
        <div className="menu-panel" role="dialog" aria-modal="true" aria-label="Site menu" onClick={() => setOpen(false)}>
          <div className="menu-sheet" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="menu-close" aria-label="Close menu" onClick={() => setOpen(false)}>
              <X size={20} />
            </button>

            <div>
              <div className="menu-links">
                {menuLinks.map((item) => (
                  <Link key={item.href} href={item.href}>
                    {item.label}
                  </Link>
                ))}
              </div>

              <div className="menu-cta-row" style={{ marginTop: 22 }}>
                <Link href="/dashboard" className="menu-tile" style={{ flex: "1 1 100%", minHeight: 92, flexDirection: "row", alignItems: "center" }}>
                  <span className="tile-icon">
                    <Sparkles size={17} />
                  </span>
                  <span style={{ display: "grid", gap: 2 }}>
                    <strong>
                      Studio <span className="badge info" style={{ marginLeft: 6 }}>New</span>
                    </strong>
                    <span>Prompt-edit any template and publish it live</span>
                  </span>
                  <ArrowUpRight size={16} style={{ marginLeft: "auto" }} />
                </Link>
                <Link href="/mcp" className="menu-tile">
                  <span className="tile-icon">
                    <Workflow size={17} />
                  </span>
                  <strong>MCP</strong>
                  <span>The library inside your AI agent</span>
                </Link>
                <Link href="/figma" className="menu-tile">
                  <span className="tile-icon">
                    <Heart size={17} />
                  </span>
                  <strong>Figma</strong>
                  <span>Layers straight into your file</span>
                </Link>
              </div>

              <div className="menu-cta-row" style={{ marginTop: 18 }}>
                {clerkEnabled ? (
                  <>
                    <OrganizationSwitcher hidePersonal afterSelectOrganizationUrl="/dashboard" afterCreateOrganizationUrl="/dashboard" />
                    <UserButton />
                  </>
                ) : (
                  <Link href="/dashboard" className="btn btn-ghost btn-block">
                    <Users size={16} />
                    {user.displayName} · {user.plan} plan
                  </Link>
                )}
              </div>
              {user.isAdmin && (
                <div style={{ marginTop: 10 }}>
                  <PlatformAdminOnly>
                    <Link href="/admin" className="btn btn-soft btn-block btn-sm">
                      <CreditCard size={14} />
                      Open admin panel
                    </Link>
                  </PlatformAdminOnly>
                </div>
              )}
            </div>

            <div className="menu-right">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h4 style={{ margin: 0 }}>Library</h4>
                <Link href="/templates" className="btn-link" style={{ fontSize: 13, display: "inline-flex", gap: 5, alignItems: "center" }}>
                  Browse all <ArrowRight size={13} />
                </Link>
              </div>
              <div className="menu-library" style={{ marginTop: 14 }}>
                {libraryTiles.map((tile) => {
                  const Icon = tile.icon;
                  return (
                    <Link key={tile.title} href={tile.href} className="menu-tile">
                      <span className="tile-icon" style={{ background: tile.hue, color: "#fff" }}>
                        <Icon size={17} />
                      </span>
                      <strong>{tile.title}</strong>
                      <span>{tile.desc}</span>
                    </Link>
                  );
                })}
                <Link href="/pricing" className="menu-tile" style={{ background: "linear-gradient(160deg,#24242a,#121216)" }}>
                  <span className="tile-icon" style={{ background: "linear-gradient(135deg,#e9ecf7,#aeb9de)", color: "#0a0a0a" }}>
                    <CreditCard size={17} />
                  </span>
                  <strong>Go Full Stack</strong>
                  <span>Unlock lifetime templates, models & hosting</span>
                </Link>
              </div>

              <div className="menu-cta-row" style={{ marginTop: 22 }}>
                <Link href="/docs" className="menu-tile" style={{ flex: 1, minHeight: 86 }}>
                  <span className="tile-icon">
                    <FileText size={16} />
                  </span>
                  <strong>Read the docs</strong>
                  <span>Editor, MCP, billing & deployment guides</span>
                </Link>
                <Link href="/contact" className="menu-tile" style={{ flex: 1, minHeight: 86 }}>
                  <span className="tile-icon">
                    <MessageSquare size={16} />
                  </span>
                  <strong>Talk to us</strong>
                  <span>Support, partnerships & feedback</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
