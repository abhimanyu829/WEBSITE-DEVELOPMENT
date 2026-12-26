"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Code2,
  FileCode2,
  Globe,
  History,
  Layers,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tablet,
  Wand2,
} from "lucide-react";

type AccentKey = "indigo" | "emerald" | "amber" | "cyan";
type ViewportKey = "desktop" | "tablet" | "mobile";

const ACCENTS: Record<
  AccentKey,
  { label: string; hex: string; soft: string; glow: string; ctaText: string; badge: string }
> = {
  indigo: {
    label: "Indigo",
    hex: "#818cf8",
    soft: "rgba(129, 140, 248, 0.16)",
    glow: "rgba(99, 102, 241, 0.28)",
    ctaText: "#09090b",
    badge: "Indigo · v1",
  },
  emerald: {
    label: "Emerald",
    hex: "#34d399",
    soft: "rgba(52, 211, 153, 0.16)",
    glow: "rgba(16, 185, 129, 0.30)",
    ctaText: "#052e16",
    badge: "Emerald · v2",
  },
  amber: {
    label: "Gold",
    hex: "#fbbf24",
    soft: "rgba(251, 191, 36, 0.16)",
    glow: "rgba(245, 158, 11, 0.28)",
    ctaText: "#1c1917",
    badge: "Gold · v2",
  },
  cyan: {
    label: "Cyan",
    hex: "#22d3ee",
    soft: "rgba(34, 211, 238, 0.16)",
    glow: "rgba(6, 182, 212, 0.28)",
    ctaText: "#083344",
    badge: "Cyan · v2",
  },
};

const SCENES = [
  { id: 0, label: "01 · Pick template", durationMs: 3600 },
  { id: 1, label: "02 · Live AI edit", durationMs: 5600 },
  { id: 2, label: "03 · Verify & resize", durationMs: 4200 },
  { id: 3, label: "04 · Publish live", durationMs: 4200 },
] as const;

const PRESET_PROMPTS: Array<{ label: string; prompt: string; headline: string; accent: AccentKey }> = [
  {
    label: "Emerald glow",
    prompt: "Switch accent to emerald, update headline to Build without limits, add soft aurora glow.",
    headline: "Build without limits.",
    accent: "emerald",
  },
  {
    label: "Luxury gold",
    prompt: "Rebrand to ABHIBHI gold palette and set headline to Crafted for ambition.",
    headline: "Crafted for ambition.",
    accent: "amber",
  },
  {
    label: "Cyber cyan",
    prompt: "Apply electric cyan theme with headline Ship AI sites in seconds.",
    headline: "Ship AI sites in seconds.",
    accent: "cyan",
  },
];

const TEMPLATES = [
  { name: "Kova Studio", tag: "SaaS", accent: "#818cf8" },
  { name: "Orbit AI", tag: "Product", accent: "#22d3ee" },
  { name: "Aurum Lab", tag: "Agency", accent: "#fbbf24" },
];

export function StudioWalkthroughAnimation() {
  const [scene, setScene] = useState(0);
  const [paused, setPaused] = useState(false);
  const [typedLen, setTypedLen] = useState(0);
  const [presetIdx, setPresetIdx] = useState(0);
  const [accent, setAccent] = useState<AccentKey>("emerald");
  const [viewport, setViewport] = useState<ViewportKey>("desktop");
  const [activeFile, setActiveFile] = useState<"theme.css" | "index.html">("theme.css");

  const activePreset = PRESET_PROMPTS[presetIdx] ?? PRESET_PROMPTS[0]!;
  const currentAccent = scene === 0 || (scene === 1 && typedLen < activePreset.prompt.length * 0.45)
    ? ACCENTS.indigo
    : ACCENTS[accent];

  const isApplied = scene >= 2 || (scene === 1 && typedLen >= activePreset.prompt.length * 0.45);
  const isPublished = scene === 3;

  useEffect(() => {
    if (paused) return;
    const duration = SCENES[scene]?.durationMs ?? 4200;
    const timer = window.setTimeout(() => {
      setScene((prev) => (prev + 1) % SCENES.length);
    }, duration);
    return () => window.clearTimeout(timer);
  }, [scene, paused]);

  useEffect(() => {
    if (scene === 2) {
      const t1 = window.setTimeout(() => setViewport("mobile"), 900);
      const t2 = window.setTimeout(() => setViewport("tablet"), 2100);
      const t3 = window.setTimeout(() => setViewport("desktop"), 3200);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
        window.clearTimeout(t3);
      };
    }
    setViewport("desktop");
  }, [scene]);

  useEffect(() => {
    if (scene !== 1) {
      setTypedLen(scene > 1 ? activePreset.prompt.length : 0);
      return;
    }
    setTypedLen(0);
    setActiveFile("theme.css");
    const interval = window.setInterval(() => {
      setTypedLen((prev) => {
        const next = prev + 2;
        if (next >= activePreset.prompt.length * 0.65) setActiveFile("index.html");
        if (next >= activePreset.prompt.length) {
          window.clearInterval(interval);
          return activePreset.prompt.length;
        }
        return next;
      });
    }, 42);
    return () => window.clearInterval(interval);
  }, [scene, activePreset.prompt]);

  const handleSelectPreset = (idx: number) => {
    const preset = PRESET_PROMPTS[idx];
    if (!preset) return;
    setPresetIdx(idx);
    setAccent(preset.accent);
    setScene(1);
    setTypedLen(0);
  };

  return (
    <section
      className="section"
      style={{ paddingTop: 12, paddingBottom: 28 }}
      aria-labelledby="studio-demo-heading"
    >
      <div className="shell">
        <div className="section-head" style={{ marginBottom: 20 }}>
          <div style={{ display: "grid", gap: 12 }}>
            <span className="eyebrow-pill">
              <Sparkles size={13} /> Interactive Studio Demo
            </span>
            <h2 id="studio-demo-heading">Watch ABHIBHIDEVELOPER Studio edit live.</h2>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", alignSelf: "flex-end" }}>
            <div className="wt-swatches" role="group" aria-label="Live preview accent">
              {(Object.keys(ACCENTS) as AccentKey[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  title={`Switch preview to ${ACCENTS[key].label}`}
                  className={`wt-swatch ${accent === key ? "is-active" : ""}`}
                  style={{ ["--swatch-color" as string]: ACCENTS[key].hex }}
                  onClick={() => {
                    setAccent(key);
                    if (scene === 0) setScene(1);
                  }}
                />
              ))}
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPaused((p) => !p)}
            >
              {paused ? <Play size={13} /> : <Pause size={13} />}
              {paused ? "Play" : "Pause"}
            </button>
          </div>
        </div>

        <div
          className="wt-shell"
          style={{
            ["--wt-accent" as string]: currentAccent.hex,
            ["--wt-accent-soft" as string]: currentAccent.soft,
            ["--wt-accent-glow" as string]: currentAccent.glow,
            ["--wt-cta-text" as string]: currentAccent.ctaText,
          }}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
        >
          {/* Top toolbar */}
          <div className="wt-topbar">
            <div className="wt-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>

            <div className="wt-address">
              <Globe size={12} />
              <span>
                {isPublished
                  ? "sites.abhibhideveloper.tech/kova-studio"
                  : "studio.abhibhideveloper.tech/kova-studio"}
              </span>
            </div>

            <div className="wt-toolbar-right">
              <div className="wt-vp-toggle" role="group" aria-label="Viewport size">
                {(
                  [
                    ["desktop", Monitor],
                    ["tablet", Tablet],
                    ["mobile", Smartphone],
                  ] as const
                ).map(([key, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    className={viewport === key ? "is-active" : ""}
                    onClick={() => setViewport(key)}
                    aria-label={`${key} preview`}
                  >
                    <Icon size={13} />
                  </button>
                ))}
              </div>
              <span className={`wt-publish-btn ${isPublished ? "is-live" : ""}`}>
                {isPublished ? <><Check size={12} /> Published</> : "Publish"}
              </span>
            </div>
          </div>

          {/* Stage */}
          <div className="wt-stage">
            {/* Scene 0: Template Picker */}
            <div className={`wt-scene ${scene === 0 ? "is-active" : ""}`} aria-hidden={scene !== 0}>
              <div className="wt-picker-head">
                <Layers size={15} />
                <span>Pick a build-verified ABHIBHIDEVELOPER template</span>
              </div>
              <div className="wt-tpl-grid">
                {TEMPLATES.map((tpl, i) => (
                  <button
                    key={tpl.name}
                    type="button"
                    className={`wt-tpl-card ${i === 0 ? "is-focused" : ""}`}
                    onClick={() => setScene(1)}
                  >
                    <div
                      className="wt-tpl-art"
                      style={{
                        background: `radial-gradient(circle at 26% 22%, ${tpl.accent}52, transparent 60%), linear-gradient(155deg, #17171f, #09090d)`,
                      }}
                    >
                      <div className="wt-tpl-art-nav">
                        <span style={{ background: tpl.accent }} />
                        <i />
                      </div>
                      <div className="wt-tpl-art-copy">
                        <b />
                        <s />
                      </div>
                      <span className="wt-tpl-art-cta" style={{ background: tpl.accent }} />
                    </div>
                    <div className="wt-tpl-foot">
                      <strong>{tpl.name}</strong>
                      <span className="badge">{tpl.tag}</span>
                    </div>
                    {i === 0 && (
                      <div className="wt-ghost-cursor" aria-hidden="true">
                        <MousePointer2 size={16} />
                      </div>
                    )}
                  </button>
                ))}
              </div>
            </div>

            {/* Scenes 1-3: Full 3-Pane Live Studio */}
            <div className={`wt-scene ${scene >= 1 ? "is-active" : ""}`} aria-hidden={scene < 1}>
              <div className="wt-workbench">
                {/* Left pane: AI Chat */}
                <div className="wt-pane wt-chat">
                  <div className="wt-pane-head">
                    <Wand2 size={13} />
                    <span>AI Assistant</span>
                    <span className="wt-model-chip">Engine v2</span>
                  </div>

                  <div className="wt-presets">
                    {PRESET_PROMPTS.map((p, idx) => (
                      <button
                        key={p.label}
                        type="button"
                        className={`wt-preset-chip ${presetIdx === idx ? "is-active" : ""}`}
                        onClick={() => handleSelectPreset(idx)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <div className="wt-msg user">
                    {activePreset.prompt.slice(0, typedLen)}
                    {scene === 1 && typedLen < activePreset.prompt.length && (
                      <span className="wt-caret" />
                    )}
                  </div>

                  <div className={`wt-msg ai ${isApplied ? "is-visible" : ""}`}>
                    <div className="wt-msg-status">
                      <Check size={13} />
                      <span>Applied 2 edits · preview live</span>
                    </div>
                    <div className="wt-diff-pills">
                      <span>+ theme.css</span>
                      <span>+ index.html</span>
                    </div>
                  </div>

                  {scene === 2 && (
                    <div className="wt-verify-stack">
                      <span><ShieldCheck size={12} /> CSP sandbox verified</span>
                      <span><History size={12} /> Immutable snapshot v2</span>
                    </div>
                  )}

                  {scene === 3 && (
                    <div className="wt-live-banner">
                      <Globe size={14} />
                      <div>
                        <strong>Deployment ready</strong>
                        <span>sites.abhibhideveloper.tech/kova-studio</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Center pane: Live Website Preview */}
                <div className="wt-pane wt-preview-host">
                  <div className={`wt-preview-canvas vp-${viewport}`}>
                    <div className="wt-site-nav">
                      <span className="wt-site-brand">ABHIBHIDEVELOPER</span>
                      <div className="wt-site-links">
                        <span>Work</span>
                        <span>Pricing</span>
                        <span>Docs</span>
                      </div>
                    </div>

                    <div className={`wt-site-hero ${scene === 1 && isApplied ? "is-editing" : ""}`}>
                      {scene === 1 && isApplied && (
                        <div className="wt-select-tag">h1 · live edit</div>
                      )}
                      <span className="wt-site-pill">
                        {isApplied ? currentAccent.badge : "Starter · v1"}
                      </span>
                      <h4>{isApplied ? activePreset.headline : "Launch faster today."}</h4>
                      <p>
                        {isApplied
                          ? "Edited live inside ABHIBHIDEVELOPER Studio with instant preview and version rollback."
                          : "Fork any template and describe changes in plain English."}
                      </p>
                      <div className="wt-site-ctas">
                        <span className="wt-site-btn-primary">
                          {isPublished ? "Live Site ↗" : "Start Building"}
                        </span>
                        <span className="wt-site-btn-ghost">Templates</span>
                      </div>
                      <div className="wt-site-cards">
                        <div />
                        <div />
                        <div />
                      </div>
                    </div>

                    {scene === 1 && isApplied && (
                      <div className="wt-preview-cursor" aria-hidden="true">
                        <MousePointer2 size={15} />
                        <span>AI</span>
                      </div>
                    )}
                    {isPublished && <div className="wt-publish-pulse" aria-hidden="true" />}
                  </div>
                </div>

                {/* Right pane: Live Code & Diff */}
                <div className="wt-pane wt-code">
                  <div className="wt-pane-head">
                    <Code2 size={13} />
                    <span>Live Files</span>
                  </div>
                  <div className="wt-file-tabs">
                    <button
                      type="button"
                      className={activeFile === "theme.css" ? "is-active" : ""}
                      onClick={() => setActiveFile("theme.css")}
                    >
                      <FileCode2 size={12} /> theme.css
                    </button>
                    <button
                      type="button"
                      className={activeFile === "index.html" ? "is-active" : ""}
                      onClick={() => setActiveFile("index.html")}
                    >
                      <FileCode2 size={12} /> index.html
                    </button>
                  </div>
                  <pre className="wt-code-view">
                    {activeFile === "theme.css" ? (
                      <>
                        <span className="wt-ln">1  :root {"{"}</span>
                        <span className="wt-ln">2    --bg: #08080b;</span>
                        <span className={`wt-ln ${isApplied ? "wt-ln-add" : ""}`}>
                          3    --accent: {currentAccent.hex};
                        </span>
                        <span className={`wt-ln ${isApplied ? "wt-ln-add" : ""}`}>
                          4    --glow: {isApplied ? "0.30" : "0.14"};
                        </span>
                        <span className="wt-ln">5    --radius: 18px;</span>
                        <span className="wt-ln">6  {"}"}</span>
                      </>
                    ) : (
                      <>
                        <span className="wt-ln">1  &lt;section class=&quot;hero&quot;&gt;</span>
                        <span className={`wt-ln ${isApplied ? "wt-ln-add" : ""}`}>
                          2    &lt;h1&gt;{isApplied ? activePreset.headline : "Launch faster today."}&lt;/h1&gt;
                        </span>
                        <span className="wt-ln">3    &lt;p&gt;ABHIBHIDEVELOPER&lt;/p&gt;</span>
                        <span className="wt-ln">4    &lt;button&gt;Start Building&lt;/button&gt;</span>
                        <span className="wt-ln">5  &lt;/section&gt;</span>
                      </>
                    )}
                  </pre>
                  <div className="wt-version-foot">
                    <History size={12} />
                    <span>{isPublished ? "v2 · Deployed" : isApplied ? "v2 · Modified" : "v1 · Clean"}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom interactive timeline */}
          <div className="wt-timeline" role="tablist" aria-label="Walkthrough scenes">
            {SCENES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={scene === s.id}
                className={`wt-tstep ${scene === s.id ? "is-active" : ""}`}
                onClick={() => setScene(s.id)}
              >
                <span className="wt-tbar">
                  <span
                    key={`${s.id}-${scene === s.id ? "on" : "off"}-${paused ? "p" : "g"}`}
                    className={scene === s.id && !paused ? "is-run" : scene > s.id ? "is-done" : ""}
                    style={{ animationDuration: `${s.durationMs}ms` }}
                  />
                </span>
                <span className="wt-tlabel">{s.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
