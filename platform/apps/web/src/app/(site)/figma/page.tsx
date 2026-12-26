import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDown, ArrowLeftRight, ArrowUpRight, Frame, Layers, RefreshCw, ShieldCheck } from "lucide-react";

export const metadata: Metadata = {
  title: "Figma plugin",
  description: "ABHIBHIDEVELOPER for Figma — place a template as an editable frame, sync edits back through MCP and rebuild the live site. Join the design-partner early access.",
};

export default function FigmaPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <Frame size={14} /> Design-partner early access
          </span>
          <h1>ABHIBHIDEVELOPER, in your Figma file.</h1>
          <p>Drop a template into Figma as an editable frame. When your team changes the design, the plugin records frame lineage and the MCP server can rebuild the live project from it — with the prompt, source files and preview staying in sync.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <a href="mailto:hello@abhihideveloper.tech?subject=Figma%20design%20partner%20access" className="btn btn-primary">
              Request early access <ArrowUpRight size={15} />
            </a>
            <Link href="/mcp" className="btn btn-ghost">
              See MCP tools <ArrowUpRight size={15} />
            </Link>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 12, paddingBottom: 24 }}>
        <div className="shell">
          <div className="figma-video-card">
            <div className="figma-video-bar">
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <i />
                <i />
                <i />
              </div>
              <span>figma · mcp rebuild demo</span>
              <span className="badge" style={{ fontSize: 11, height: 22 }}>Live preview</span>
            </div>
            <video
              className="figma-video-el"
              src="/videos/mcp-figma-rebuild-v4.mp4"
              autoPlay
              loop
              muted
              playsInline
              preload="metadata"
              controlsList="nodownload"
              disablePictureInPicture
            />
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 24 }}>
        <div className="shell">
          <div className="four-col">
            {[
              { icon: Layers, title: "Editable layers", text: "Templates are placed as real text, shape and frame layers — not a flat screenshot. Change copy, colour and spacing like any Figma design." },
              { icon: RefreshCw, title: "Frame lineage", text: "The plugin sends file key, node id, project id and asset source to the backend and stores them in figma_frames for every placed frame." },
              { icon: ShieldCheck, title: "Agent rebuild", text: "abhihideveloper_start lists connected Figma frames. The abhihideveloper_figma_sync tool reads the frame, maps changes to the source project and queues a rebuild." },
              { icon: Frame, title: "Reconnect safely", text: "Close Figma and come back later: lineage is stored server-side, so the plugin re-associates frames when you reopen the file." },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="glass-card">
                  <div className="card-icon">
                    <Icon size={18} />
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="bento-grid">
            <div className="glass-card">
              <span className="eyebrow-pill" style={{ marginBottom: 18 }}>How the loop works</span>
              <h3 style={{ fontSize: 30, marginBottom: 16 }}>Figma → relay → MCP → rebuild.</h3>
              <div className="terminal">
                <div className="terminal-bar">
                  <i />
                  <i />
                  <i />
                  <span style={{ marginLeft: 8 }}>figma-relay · architecture</span>
                </div>
                <div className="terminal-body figma-arch-body">
                  <div className="figma-arch-row">
                    <div className="figma-arch-node">
                      <span className="figma-arch-tag">Client</span>
                      <strong>Figma Plugin</strong>
                      <span>Figma sandbox</span>
                    </div>
                    <div className="figma-arch-link-x" aria-hidden="true">
                      <ArrowLeftRight size={15} />
                    </div>
                    <div className="figma-arch-node">
                      <span className="figma-arch-tag">Transport</span>
                      <strong>WebSocket Relay</strong>
                      <span>MCP server node</span>
                    </div>
                  </div>
                  <div className="figma-arch-connectors" aria-hidden="true">
                    <div className="figma-arch-link-y">
                      <ArrowDown size={13} />
                      <span>frame key + node id</span>
                    </div>
                    <div className="figma-arch-link-y">
                      <ArrowDown size={13} />
                      <span>signed tool call</span>
                    </div>
                  </div>
                  <div className="figma-arch-row">
                    <div className="figma-arch-node">
                      <span className="figma-arch-tag">Database</span>
                      <strong>figma_frames</strong>
                      <span>Postgres lineage</span>
                    </div>
                    <div className="figma-arch-link-x" aria-hidden="true">
                      <ArrowLeftRight size={15} />
                    </div>
                    <div className="figma-arch-node figma-arch-node-accent">
                      <span className="figma-arch-tag">Action</span>
                      <strong>abhihideveloper_figma_sync</strong>
                      <span>→ rebuild project</span>
                    </div>
                  </div>
                </div>
              </div>
              <p style={{ marginTop: 16 }}>The backend stores lineage, never your Figma document. Rebuilds are queued as background jobs and verified by the sandbox provider before preview or deploy.</p>
            </div>
            <div className="glass-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 20 }}>
              <div>
                <h3>What early partners get</h3>
                <ul className="prose" style={{ paddingLeft: 18, margin: "14px 0 0", fontSize: 14 }}>
                  <li>Private plugin build for your Figma organisation</li>
                  <li>Frame lineage enabled on your workspace</li>
                  <li>Priority rebuild queue and onboarding call</li>
                  <li>Direct roadmap input on Figma → code fidelity</li>
                </ul>
              </div>
              <div className="alert info">
                <span>
                  The plugin + relay are currently rolling out to design partners. The <code>figma_frames</code> table, MCP frame listing and <code>abhihideveloper_figma_sync</code> surface are reserved in the architecture.
                </span>
              </div>
              <a href="mailto:hello@abhihideveloper.tech?subject=Figma%20design%20partner%20access" className="btn btn-primary btn-block">
                Join the design-partner program <ArrowUpRight size={15} />
              </a>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
