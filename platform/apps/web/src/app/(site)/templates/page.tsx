import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { getStore, publicTemplate } from "@getlayers/db";
import { TemplateExplorer } from "@/components/TemplateExplorer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Template library",
  description: "Browse build-verified cinematic website templates. Click any template to fork it into the AI Studio, edit by prompt and publish.",
};

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<{ search?: string; category?: string }> }) {
  const params = await searchParams;
  let templates: ReturnType<typeof publicTemplate>[] = [];
  try {
    const rows = await getStore().listTemplates({ publishedOnly: true });
    templates = rows.map(publicTemplate);
  } catch {
    templates = [];
  }
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">New templates arrive weekly</span>
          <h1>Pick a starting point. Make it unmistakably yours.</h1>
          <p>Every template is build-verified before it appears here. Click a card to fork it into your workspace and open the Lovable-style Studio — no code required.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <Link href="/pricing" className="chip">
              Free plan includes 2 projects <ArrowUpRight size={12} />
            </Link>
            <span className="chip">{templates.length} live templates</span>
          </div>
        </div>
      </section>
      <section style={{ paddingBottom: 40 }}>
        <div className="shell">
          <TemplateExplorer templates={templates} initialSearch={params.search ?? ""} initialCategory={params.category ?? "All"} />
        </div>
      </section>
    </>
  );
}
