import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Aperture, Blend, Box, Fingerprint, Layers, Palette, PenTool, Sparkles, Type, Waves, Wind, Zap } from "lucide-react";
import { CopyButton } from "@/components/CopyButton";

export const metadata: Metadata = {
  title: "13 free AI design tools",
  description: "Explore 13 prompt-ready AI design tools: particles, kinetic type, live ocean, halftone, Voronoi, ink smoke, light trails, ASCII studio and more. Copy a prompt or open a template in Studio.",
};

const tools = [
  { name: "Particle Forms", slug: "particle-forms", desc: "Turn a word or silhouette into thousands of drifting particles with depth and bloom.", tag: "WebGL", icon: Sparkles, art: "radial-gradient(circle at 30% 30%, #b9c8ff 0 2px, transparent 3px), radial-gradient(circle at 65% 60%, #ffffff 0 1.5px, transparent 2.5px), radial-gradient(500px 200px at 50% 50%, #3a4bb8, #0b0d20)", prompt: "Create a cinematic hero with a headline formed from 5,000 drifting particles, deep cobalt lighting and a slow cursor-reactive swirl." },
  { name: "Kinetic Type", slug: "kinetic-type", desc: "Oversized typography that slides, scales and snaps to the scroll with intent.", tag: "Motion", icon: Type, art: "linear-gradient(120deg, #e8ff47 0 35%, #0b0bf7 35% 70%, #0a0a0a 70%)", prompt: "Build a kinetic typography landing page with giant words sliding horizontally as the user scrolls and an acid-lime / cobalt palette." },
  { name: "Ransom Note Type", slug: "ransom-note-type", desc: "Cut-out collage headlines assembled from mixed weights, paper scraps and tape.", tag: "CSS", icon: PenTool, art: "repeating-linear-gradient(45deg, #e8e0cf 0 22px, #1a1a1a 22px 24px, #e65232 24px 48px, #f5f0e6 48px 72px)", prompt: "Design a punk zine hero with a ransom-note headline made of mismatched cut-out letters, torn paper cards and rotated stickers." },
  { name: "Live Ocean", slug: "live-ocean", desc: "A real-time water surface with fresnel reflections and slow sunset swell.", tag: "WebGL", icon: Waves, art: "linear-gradient(180deg, #ffb26b 0%, #2b4d7a 45%, #071a2c 100%)", prompt: "Create a real-time ocean hero with a low golden sun, gentle rolling waves and a glassy horizon behind the headline." },
  { name: "Halftone Pulse", slug: "halftone-pulse", desc: "Print-inspired dot grids that ripple around the cursor like a living poster.", tag: "Canvas", icon: Aperture, art: "radial-gradient(circle, #0a0a0a 0 2px, transparent 2.5px) 0 0/12px 12px, radial-gradient(circle at 50% 50%, #ffe45c, #ff6b4a 60%, #2a0f3f)", prompt: "Create a hero with an interactive halftone dot field that pulses and warps around the cursor, warm yellow-to-coral gradient and heavy editorial type." },
  { name: "Voronoi Mosaic", slug: "voronoi-mosaic", desc: "Shatter any image into generative cells that reassemble on hover.", tag: "Canvas", icon: Blend, art: "conic-gradient(from 30deg at 40% 40%, #6c5ce7, #00cec9, #fdcb6e, #e17055, #6c5ce7)", prompt: "Build a portfolio hero that shatters into a Voronoi mosaic of generative colour cells and reassembles smoothly on hover." },
  { name: "Sketchify SVG", slug: "sketchify-svg", desc: "Turn clean vector outlines into hand-drawn, wobbly ink illustrations.", tag: "SVG", icon: Fingerprint, art: "repeating-linear-gradient(115deg, transparent 0 9px, #e8e8e8 9px 10px), #101010", prompt: "Create a playful landing page illustrated with hand-drawn wobbly SVG doodles, sketchy underlines and notebook-paper cards." },
  { name: "Ink Smoke", slug: "ink-smoke", desc: "Fluid ink plumes in water — slow, hypnotic and perfect behind a serif headline.", tag: "WebGL", icon: Wind, art: "radial-gradient(ellipse at 30% 60%, #7b2cbf 0%, transparent 50%), radial-gradient(ellipse at 70% 30%, #ff6d00 0%, transparent 45%), #070312", prompt: "Create a calm editorial hero with slow ink plumes diffusing through dark water, soft purple and amber clouds and a light serif headline." },
  { name: "Light Trails", slug: "light-trails", desc: "Long-exposure neon streaks that wrap around 3D objects and follow scroll velocity.", tag: "WebGL", icon: Zap, art: "linear-gradient(100deg, transparent 30%, #4cc9f0 45%, #f72585 55%, transparent 70%), #06060c", prompt: "Build a late-night product launch page with neon light trails wrapping around a floating object, deep navy canvas and electric pink highlights." },
  { name: "Depth Swarm", slug: "depth-swarm", desc: "A flock of typographic fragments moving in 3D space with bokeh depth of field.", tag: "WebGL", icon: Box, art: "radial-gradient(circle at 20% 30%, #c8ff3d 0 2px, transparent 3px), radial-gradient(circle at 70% 65%, #c8ff3d 0 1px, transparent 2px), #080d0b", prompt: "Create an experimental studio homepage with a 3D swarm of small lime-green shapes drifting in dark space and a bold monospace headline." },
  { name: "Liquid Colour", slug: "liquid-colour", desc: "Molten gradient blobs that merge like oil paint for dreamy section backgrounds.", tag: "Shader", icon: Palette, art: "radial-gradient(circle at 25% 35%, #ff8fab, transparent 45%), radial-gradient(circle at 70% 40%, #7bdff2, transparent 45%), radial-gradient(circle at 50% 80%, #b2f7ef, transparent 45%), #1b1035", prompt: "Create a dreamy landing page with slow-merging liquid gradient blobs in pink, aqua and lavender behind glassmorphism cards." },
  { name: "ASCII Studio", slug: "ascii-studio", desc: "Render type and images as living ASCII art with terminal-era charm.", tag: "Canvas", icon: Layers, art: "repeating-linear-gradient(0deg, #101810 0 3px, transparent 3px 6px), radial-gradient(circle at 50% 50%, #7dff8a, #071208)", prompt: "Build a developer tool landing page where the hero illustration is rendered as animated green ASCII art on a near-black terminal canvas." },
  { name: "Dither Reveal", slug: "dither-reveal", desc: "Ordered-dither image reveals driven by scroll, with retro 1-bit texture.", tag: "Canvas", icon: Blend, art: "radial-gradient(circle, #ffffff 0 1px, transparent 1.5px) 0 0/6px 6px, linear-gradient(135deg, #1a1a1a, #7c6cff)", prompt: "Create a bold portfolio with a scroll-driven dither reveal over large project images, 1-bit black and violet palette and oversized captions." },
];

export default function ToolsPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <Sparkles size={14} /> 13 prompt-ready effect tools
          </span>
          <h1>AI design tools that make a page feel alive.</h1>
          <p>Copy a ready prompt, paste it into any model, or bring the effect into a ABHIBHIDEVELOPER template and tune it in the Studio. Each prompt is English-only and written to produce production-grade motion, depth and atmosphere.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <Link href="/templates" className="btn btn-primary">
              Open in a template <ArrowUpRight size={15} />
            </Link>
            <Link href="/mcp" className="btn btn-ghost">
              Run through MCP <ArrowUpRight size={15} />
            </Link>
          </div>
        </div>
      </section>

      <section style={{ paddingBottom: 40 }}>
        <div className="shell">
          <div className="tool-grid">
            {tools.map((tool, index) => {
              const Icon = tool.icon;
              return (
                <article key={tool.slug} className="tool-card">
                  <div>
                    <div className="tool-art" style={{ background: tool.art, backgroundSize: "cover" }}>
                      <span style={{ position: "absolute", left: 12, top: 12, width: 32, height: 32, borderRadius: 10, display: "grid", placeItems: "center", background: "rgba(6,6,6,.62)", border: "1px solid rgba(255,255,255,.14)", backdropFilter: "blur(8px)" }}>
                        <Icon size={16} />
                      </span>
                      <span className="badge" style={{ position: "absolute", right: 12, bottom: 12 }}>
                        {String(index + 1).padStart(2, "0")} · {tool.tag}
                      </span>
                    </div>
                    <h3>{tool.name}</h3>
                    <p>{tool.desc}</p>
                  </div>
                  <div className="tool-meta">
                    <span className="mono">{tool.slug}</span>
                    <CopyButton text={tool.prompt} label="Copy prompt" />
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="cta-band">
            <div>
              <span className="eyebrow-pill" style={{ marginBottom: 16 }}>
                <Sparkles size={14} /> From effect to live site
              </span>
              <h2>Turn any tool prompt into a template edit.</h2>
            </div>
            <Link href="/templates" className="btn btn-primary btn-lg">
              Browse templates <ArrowUpRight size={17} />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
