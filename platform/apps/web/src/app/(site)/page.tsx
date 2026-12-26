import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, CircleDot, Globe, Layers, ShieldCheck, Sparkles, Wand2, Workflow } from "lucide-react";
import { getStore, publicTemplate } from "@getlayers/db";
import type { PublicTemplate } from "@getlayers/shared";
import { TemplateCard } from "@/components/TemplateCard";
import { VideoShowcase } from "@/components/VideoShowcase";
import { StudioWalkthroughAnimation } from "@/components/StudioWalkthroughAnimation";

export const dynamic = "force-dynamic";

async function loadTemplates(): Promise<PublicTemplate[]> {
  try {
    const rows = await getStore().listTemplates({ publishedOnly: true, limit: 6 });
    return rows.map(publicTemplate);
  } catch {
    return [];
  }
}

const faqs = [
  {
    q: "Is there anything I can try for free?",
    a: "Not everything is free — full access, premium templates, advanced AI models and higher quotas require a paid subscription. Only the Free starter plan is available at no cost, and it includes 2 active projects, 20 AI edits per month, 1 live deployment, the Studio Local Engine and community support. Upgrade anytime when you need more.",
  },
  {
    q: "How does the Lovable-style editor work?",
    a: "Open any template and the Studio creates a remix of your own. You describe changes in plain English in the chat — colours, headlines, copy, CTA labels, corner radius, type style, section visibility and more. The model returns validated file operations, your project is versioned, and the live preview refreshes immediately. Press Publish to host it on the internet.",
  },
  {
    q: "Who controls which AI models I can use?",
    a: "The platform admin. Every model has an enabled flag, an allowed-plans list, a per-run token budget and a per-minute rate limit. Disabled or unavailable models are rejected with a clear error — never silently swapped for a cheaper model. Only models that pass those checks appear in the editor dropdown.",
  },
  {
    q: "Can my AI agent edit and publish projects through MCP?",
    a: "Yes. Create an MCP key in Dashboard → MCP and connect Claude Desktop, Cursor, Codex or any MCP client. Tools include abhihideveloper_start, list_templates, create_project_from_template, apply_ai_edit, get_preview_url, deploy_project, list_deployments and get_usage. Every call is scoped to your workspace, entitlement-checked, rate-limited and audited.",
  },
  {
    q: "What happens when I publish a site?",
    a: "Publishing captures an immutable snapshot of your files, verifies the HTML in an isolated sandbox, stores a deployment record and serves the site from a CSP-sandboxed origin. You can roll back to any earlier ready deployment in one click. Add a custom domain from your dashboard when you are ready.",
  },
  {
    q: "Do you support payments in India?",
    a: "Yes. Checkout runs through Razorpay with UPI, cards and netbanking. Subscriptions and one-time Full Stack purchases are verified with HMAC signatures and Razorpay webhooks, with idempotent processing, a dead-letter queue and a reconciliation job. Prices are shown in INR, inclusive of GST.",
  },
];

export default async function HomePage() {
  const templates = await loadTemplates();
  const [heroTemplate, ...restTemplates] = templates;
  const gridTemplates = templates.slice(0, 6);

  return (
    <>
      <div className="hero-wrap" style={{ paddingTop: 2 }}>
        <section className="hero-card" aria-labelledby="hero-title">
          <div className="hero-orbit one" />
          <div className="hero-orbit two" />

          <div className="hero-float left">
            <span className="float-avatar">A</span>
            <span>
              <b>Prompt applied in 2.1s</b>
              3 files versioned · preview refreshed
            </span>
          </div>
          <div className="hero-float right">
            <span className="float-avatar" style={{ background: "linear-gradient(135deg,#b8ffd6,#5fd99a)" }}>
              <Globe size={15} />
            </span>
            <span>
              <b>Published to the internet</b>
              sites.abhihideveloper.tech/kova-spring-drop
            </span>
          </div>

          <div className="hero-content">
            <span className="hero-trust">
              <Sparkles size={14} />
              Trusted by 1,000+ creators · Agent-ready through MCP
            </span>
            <h1 className="hero-title" id="hero-title">
              Cinematic AI sites,
              <br />
              made easy.
            </h1>
            <p className="hero-sub">
              Fork a prompt-grade template, describe the change in plain English, watch the preview update live and publish it to the internet — no code, no broken layouts, no chaos.
            </p>
            <div className="hero-actions">
              <Link href="/pricing" className="btn btn-primary btn-lg">
                Get unlimited access
                <span className="spark">
                  <Sparkles size={14} />
                </span>
              </Link>
              <Link href="/dashboard" className="btn btn-ghost btn-lg">
                Open Studio
                <ArrowUpRight size={17} />
              </Link>
            </div>
            <div className="hero-meta">
              <span>
                <Check size={13} /> 20 free AI edits every month
              </span>
              <span>
                <Check size={13} /> Admin-controlled models
              </span>
              <span>
                <Check size={13} /> One-click hosting & rollback
              </span>
            </div>
          </div>
        </section>
      </div>

      <div className="marquee" style={{ marginTop: 18 }} aria-hidden="true">
        <div className="marquee-track">
          {[
            "New templates arrive weekly",
            "Build-verified in an isolated sandbox",
            "Admin-controlled AI models",
            "MCP server included",
            "Razorpay secured checkout",
            "Prompt is a first-class deliverable",
            "New templates arrive weekly",
            "Build-verified in an isolated sandbox",
            "Admin-controlled AI models",
            "MCP server included",
            "Razorpay secured checkout",
            "Prompt is a first-class deliverable",
          ].map((item, index) => (
            <span key={`${item}-${index}`}>
              <CircleDot size={11} /> {item}
            </span>
          ))}
        </div>
      </div>

      <VideoShowcase />

      <section className="section">
        <div className="shell">
          <div className="section-head">
            <div style={{ display: "grid", gap: 16 }}>
              <span className="eyebrow-pill">New templates arrive weekly</span>
              <h2>Immersive website prompts</h2>
            </div>
            <Link href="/templates" className="btn btn-ghost">
              All Templates <ArrowRight size={15} />
            </Link>
          </div>

          {gridTemplates.length > 0 ? (
            <div className="template-grid">
              {gridTemplates.map((template, index) => (
                <TemplateCard key={template.id} template={template} priority={index < 3} />
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <h3>The library is warming up.</h3>
              <p>An admin can upload the first HTML template from the admin panel, or connect Supabase to load the seeded catalog.</p>
              <Link href="/admin/templates" className="btn btn-primary btn-sm">
                Upload a template <ArrowUpRight size={14} />
              </Link>
            </div>
          )}
        </div>
      </section>

      <section className="section-tight">
        <div className="shell">
          <div className="stats-strip">
            <div className="stat-tile">
              <b>100+</b>
              <span>Median mobile performance target across templates</span>
            </div>
            <div className="stat-tile">
              <b>100+</b>
              <span>Technical SEO score out of the box — sitemap, JSON-LD, canonical</span>
            </div>
            <div className="stat-tile">
              <b>100+</b>
              <span>AI design tools and effect prompts included in the library</span>
            </div>
            <div className="stat-tile">
              <b>1 click</b>
              <span>From finished preview to a live, rollback-safe deployment</span>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="how-it-works">
        <div className="shell">
          <div className="section-head">
            <div style={{ display: "grid", gap: 14 }}>
              <span className="eyebrow-pill">Find it · Make it yours · Ship it</span>
              <h2>One prompt from idea to internet.</h2>
            </div>
            <p>Three steps. No local setup, no deployment pipeline to babysit, no design hand-off.</p>
          </div>

          <div className="steps-grid">
            <article className="step-card">
              <div>
                <div className="step-visual" style={{ background: "radial-gradient(circle at 30% 20%, rgba(126,150,255,.35), transparent 55%), #0b0b0b" }}>
                  <Layers size={30} />
                </div>
                <span className="step-num">STEP 01 / FIND IT</span>
                <h3>Pick a template that already looks expensive.</h3>
                <p>Every template is build-verified before publishing. Browse by mood, industry or stack and fork it into your workspace in one click.</p>
              </div>
              <div style={{ marginTop: 22 }}>
                <Link href="/templates" className="btn-link" style={{ fontSize: 13.5, display: "inline-flex", gap: 6, alignItems: "center" }}>
                  Browse the library <ArrowRight size={14} />
                </Link>
              </div>
            </article>

            <article className="step-card">
              <div>
                <div className="step-visual" style={{ background: "radial-gradient(circle at 70% 20%, rgba(255,208,140,.28), transparent 55%), #0b0b0b" }}>
                  <Wand2 size={30} />
                </div>
                <span className="step-num">STEP 02 / MAKE IT YOURS</span>
                <h3>Describe the change. Watch it happen.</h3>
                <p>“Make the accent emerald green, change the headline to Built for motion and hide the story section.” The Studio applies versioned edits and refreshes the preview instantly.</p>
              </div>
              <div style={{ marginTop: 22 }}>
                <Link href="/dashboard" className="btn-link" style={{ fontSize: 13.5, display: "inline-flex", gap: 6, alignItems: "center" }}>
                  Open the Studio editor <ArrowRight size={14} />
                </Link>
              </div>
            </article>

            <article className="step-card">
              <div>
                <div className="step-visual" style={{ background: "radial-gradient(circle at 45% 30%, rgba(120,255,180,.25), transparent 55%), #0b0b0b" }}>
                  <Globe size={30} />
                </div>
                <span className="step-num">STEP 03 / SHIP IT</span>
                <h3>Publish to the internet, roll back anytime.</h3>
                <p>One click captures an immutable snapshot and hosts it at a live URL. Every deployment is kept in history so you can promote or roll back without drama.</p>
              </div>
              <div style={{ marginTop: 22 }}>
                <Link href="/pricing" className="btn-link" style={{ fontSize: 13.5, display: "inline-flex", gap: 6, alignItems: "center" }}>
                  See plans & hosting <ArrowRight size={14} />
                </Link>
              </div>
            </article>
          </div>
        </div>
      </section>

      <StudioWalkthroughAnimation />

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="bento-grid">
            <article className="bento-card">
              <div>
                <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
                  <Workflow size={14} /> MCP-native
                </span>
                <h3>Or let your agent do it all.</h3>
                <p>Connect Claude Desktop, Cursor or Codex to the ABHIBHIDEVELOPER MCP server. Your agent can list templates, create a project, apply AI edits, fetch a signed preview and deploy — using the same entitlement gate as the web Studio.</p>
              </div>
              <div className="terminal">
                <div className="terminal-bar">
                  <i />
                  <i />
                  <i />
                  <span style={{ marginLeft: 8 }}>claude · abhihideveloper-mcp</span>
                </div>
                <div className="terminal-body mcp-trace">
                  {[
                    {
                      cmd: "abhihideveloper_start",
                      args: "{}",
                      result: "plan: pro · 11 tools ready",
                    },
                    {
                      cmd: "create_project_from_template",
                      args: '{ templateSlug: "kova" }',
                      result: "project 5555… · Kova Remix",
                    },
                    {
                      cmd: "apply_ai_edit",
                      args: '{ prompt: "accent emerald, headline …" }',
                      result: "1 file changed · preview refreshed",
                    },
                    {
                      cmd: "deploy_project",
                      args: "{ projectId }",
                      result: "live at /sites/5555…",
                      highlight: true,
                    },
                  ].map((step) => (
                    <div key={step.cmd} className="mcp-trace-row">
                      <div className="mcp-trace-call">
                        <span className="mcp-trace-arrow">→</span>
                        <span className="mcp-trace-cmd">{step.cmd}</span>
                        <span className="mcp-trace-args">{step.args}</span>
                      </div>
                      <div className="mcp-trace-res">
                        <span className="mcp-trace-ok">✓</span>
                        <span className={step.highlight ? "mcp-trace-live" : undefined}>{step.result}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="chip-row">
                <Link href="/mcp" className="btn btn-ghost btn-sm">
                  Explore MCP <ArrowUpRight size={14} />
                </Link>
                <Link href="/dashboard/mcp" className="btn-link" style={{ fontSize: 13 }}>
                  Create an API key →
                </Link>
              </div>
            </article>

            <article className="bento-card" style={{ background: "radial-gradient(520px 280px at 80% 0%, rgba(191,208,255,.2), transparent 70%), linear-gradient(160deg,#181818,#090909)" }}>
              <div>
                <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
                  <ShieldCheck size={14} /> Full Stack
                </span>
                <h3>Source code with AI orchestration.</h3>
                <p>Ships with the rules, skills and verification scripts an agent needs to rebuild any page — and an admin panel that stays in control of every model, template and rupee.</p>
              </div>
              <div className="quick-grid">
                {["One-time lifetime access", "Admin-controlled AI models", "Razorpay billing & entitlements", "Code-view + version rollback", "MCP keys, audit & rate limits", "Custom domains & CSP-sandboxed hosting"].map((item) => (
                  <div key={item} className="quick-tile" style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: "12px 13px" }}>
                    <Check size={14} style={{ color: "#c9d4ff", flex: "0 0 auto" }} />
                    <strong style={{ fontWeight: 400, fontSize: 12.5 }}>{item}</strong>
                  </div>
                ))}
              </div>
              <div className="chip-row">
                <Link href="/pricing" className="btn btn-primary btn-sm">
                  Go Full Stack <Sparkles size={14} />
                </Link>
                <Link href="/docs" className="btn btn-ghost btn-sm">
                  Read the docs <ArrowUpRight size={14} />
                </Link>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 24 }}>
        <div className="shell">
          <div className="cta-band">
            <div>
              <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
                <Wand2 size={14} /> Make it yours
              </span>
              <h2>
                Your next site should feel
                <br />
                impossible to ignore.
              </h2>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Link href="/templates" className="btn btn-primary btn-lg">
                Start from a template <ArrowRight size={17} />
              </Link>
              <Link href="/tools" className="btn btn-ghost btn-lg">
                Explore 13 tools <ArrowUpRight size={17} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell" style={{ maxWidth: 980 }}>
          <div className="section-head" style={{ justifyContent: "center", textAlign: "center" }}>
            <div style={{ display: "grid", gap: 12, justifyItems: "center" }}>
              <span className="eyebrow-pill">Before you ask</span>
              <h2>Frequently asked questions</h2>
            </div>
          </div>
          <div className="faq-list">
            {faqs.map((item, index) => (
              <details key={item.q} className="faq-item" open={index === 0}>
                <summary>
                  {item.q}
                  <span className="plus">+</span>
                </summary>
                <div className="faq-body">{item.a}</div>
              </details>
            ))}
          </div>
        </div>
      </section>

      {restTemplates.length > 0 && (
        <div className="shell" style={{ paddingBottom: 10 }}>
          <div className="glass-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 18, flexWrap: "wrap" }}>
            <div>
              <strong style={{ fontWeight: 500, letterSpacing: "-0.02em" }}>Built for real businesses, not weekend demos.</strong>
              <p style={{ marginTop: 4 }}>Clerk organisations, Supabase Postgres with RLS, Razorpay webhooks, MCP audit trails, sandboxed previews and one-click rollback are all wired in.</p>
            </div>
            <Link href="/docs#architecture" className="btn btn-ghost btn-sm">
              See the architecture <ArrowUpRight size={14} />
            </Link>
          </div>
        </div>
      )}
    </>
  );
}
