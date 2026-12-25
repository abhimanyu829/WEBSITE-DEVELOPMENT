import Link from "next/link";
import { ArrowLeft, Compass } from "lucide-react";

export default function NotFound() {
  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, textAlign: "center", background: "radial-gradient(700px 380px at 50% 0%, rgba(191,208,255,.12), transparent 65%), #060606" }}>
      <div style={{ display: "grid", justifyItems: "center", gap: 14, maxWidth: 520 }}>
        <span className="eyebrow-pill">
          <Compass size={14} /> 404 · Off the map
        </span>
        <h1 style={{ margin: 0, fontSize: "clamp(46px, 8vw, 92px)", fontWeight: 400, letterSpacing: "-0.06em", lineHeight: 0.95 }} className="grad-text">
          This layer isn&apos;t here.
        </h1>
        <p className="muted" style={{ margin: 0, lineHeight: 1.6 }}>
          The page may have moved, been unpublished, or never existed. Head back to the library and pick a template instead.
        </p>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center", marginTop: 8 }}>
          <Link href="/templates" className="btn btn-primary">
            Browse templates
          </Link>
          <Link href="/" className="btn btn-ghost">
            <ArrowLeft size={15} /> Back home
          </Link>
        </div>
      </div>
    </div>
  );
}
