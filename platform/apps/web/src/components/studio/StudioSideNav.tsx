"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface StudioNavLink {
  href: string;
  label: string;
  group: string;
}

export function StudioSideNav({ links, projectName, projectId }: { links: StudioNavLink[]; projectName: string; projectId: string }) {
  const pathname = usePathname();
  const base = `/studio/editor/${projectId}`;
  const groups = Array.from(new Set(links.map((link) => link.group)));
  return (
    <aside style={{ display: "grid", gap: 16, alignContent: "start" }}>
      <div className="glass-card" style={{ padding: 14 }}>
        <span className="eyebrow-pill">Studio</span>
        <h2 style={{ fontSize: 15, margin: "10px 0 4px" }}>{projectName}</h2>
        <p className="faint" style={{ fontSize: 11.5, margin: 0 }}>Full-stack workspace. Protected source stays server-side.</p>
      </div>
      {groups.map((group) => (
        <div key={group} style={{ display: "grid", gap: 4 }}>
          <span className="nav-label">{group}</span>
          {links.filter((link) => link.group === group).map((link) => {
            const exact = link.href === base;
            const active = exact ? pathname === link.href : pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link key={link.href} href={link.href} className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`} style={{ justifyContent: "flex-start" }}>
                {link.label}
              </Link>
            );
          })}
        </div>
      ))}
      <div style={{ display: "grid", gap: 6 }}>
        <Link href="/studio" className="btn btn-ghost btn-sm">All projects</Link>
        <Link href="/dashboard" className="btn btn-ghost btn-sm">Dashboard</Link>
      </div>
    </aside>
  );
}
