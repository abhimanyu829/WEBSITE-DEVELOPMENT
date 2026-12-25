import Link from "next/link";
import { LogoMark } from "@/components/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ minHeight: "100vh", display: "grid", gridTemplateRows: "auto 1fr", background: "radial-gradient(900px 500px at 50% 0%, rgba(191,208,255,.12), transparent 65%), #060606" }}>
      <header style={{ padding: "20px 24px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Link href="/" className="app-brand">
          <span className="logo-box">
            <LogoMark size={20} />
          </span>
          ABHIBHIDEVELOPER
        </Link>
        <Link href="/templates" className="btn btn-ghost btn-sm">
          Browse library
        </Link>
      </header>
      <main style={{ display: "grid", placeItems: "center", padding: "20px 16px 60px" }}>{children}</main>
    </div>
  );
}
