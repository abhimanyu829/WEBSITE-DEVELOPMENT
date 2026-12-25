"use client";

import { useState } from "react";
import { Loader2, SlidersHorizontal, Sparkles } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

export function StudioInspector({ sessionId, tokens, enabled, disabledReason }: { sessionId: string; tokens: Record<string, string>; enabled: boolean; disabledReason?: string }) {
  const [accent, setAccent] = useState(tokens["--accent"] ?? "#2563eb");
  const [background, setBackground] = useState(tokens["--bg"] ?? "#0b0c10");
  const [fontSize, setFontSize] = useState("16");
  const [fontFamily, setFontFamily] = useState(tokens["--font-display"] ?? "Onest");
  const [sectionSpacing, setSectionSpacing] = useState("64");
  const [radius, setRadius] = useState(tokens["--radius"] ?? "18");
  const [alignment, setAlignment] = useState("left");
  const [borderWidth, setBorderWidth] = useState("1");
  const [shadow, setShadow] = useState("soft");
  const [animation, setAnimation] = useState("none");
  const [imagePlacement, setImagePlacement] = useState("cover");
  const [componentAlignment, setComponentAlignment] = useState("stretch");
  const [sectionOrder, setSectionOrder] = useState("hero, features, contact");
  const [visibleDesktop, setVisibleDesktop] = useState(true);
  const [visibleMobile, setVisibleMobile] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function queueChange() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const prompt = `Update the visual properties: accent color ${accent}, background ${background}, base font size ${fontSize}px, display font ${fontFamily}, section spacing ${sectionSpacing}px, corner radius ${radius}px, text alignment ${alignment}, border width ${borderWidth}px, shadow ${shadow}, animation ${animation}, image placement ${imagePlacement}, component alignment ${componentAlignment}, section order ${sectionOrder}, desktop visible ${visibleDesktop ? "yes" : "no"}, mobile visible ${visibleMobile ? "yes" : "no"}.`;
    const result = await apiRequest<{ task: { id: string; state: string; summary?: string | null } }>("/api/editor/agent/tasks", { method: "POST", body: { sessionId, prompt } });
    if (!result.ok || !result.data?.task) setError(result.error ?? "Could not queue the inspector change.");
    else setNotice(`Change queued as an authorized agent task (${result.data.task.state}). ${result.data.task.summary ?? ""}`.trim());
    setBusy(false);
  }

  if (!enabled) {
    return (
      <div className="glass-card">
        <h3>Design inspector</h3>
        <p className="muted">{disabledReason ?? "Visual property editing is restricted on your current plan."}</p>
      </div>
    );
  }

  const fields: Array<{ label: string; value: string; set: (value: string) => void; type: string; options?: string[] }> = [
    { label: "Accent color", value: accent, set: setAccent, type: "color" },
    { label: "Background", value: background, set: setBackground, type: "color" },
    { label: "Base font size (px)", value: fontSize, set: setFontSize, type: "number" },
    { label: "Display font family", value: fontFamily, set: setFontFamily, type: "text" },
    { label: "Section spacing (px)", value: sectionSpacing, set: setSectionSpacing, type: "number" },
    { label: "Corner radius (px)", value: radius, set: setRadius, type: "number" },
    { label: "Text alignment", value: alignment, set: setAlignment, type: "select", options: ["left", "center", "right"] },
    { label: "Border width (px)", value: borderWidth, set: setBorderWidth, type: "number" },
    { label: "Shadow", value: shadow, set: setShadow, type: "select", options: ["none", "soft", "medium", "strong"] },
    { label: "Animation", value: animation, set: setAnimation, type: "select", options: ["none", "fade", "slide-up", "scale"] },
    { label: "Image placement", value: imagePlacement, set: setImagePlacement, type: "select", options: ["cover", "contain", "left", "right", "background"] },
    { label: "Component alignment", value: componentAlignment, set: setComponentAlignment, type: "select", options: ["stretch", "flex-start", "center", "flex-end"] },
    { label: "Section order", value: sectionOrder, set: setSectionOrder, type: "text" },
  ];

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}><SlidersHorizontal size={15} style={{ verticalAlign: "-2px" }} /> Design inspector</h3>
      <p className="faint" style={{ fontSize: 11.5, margin: 0 }}>Property edits are queued as authorized agent tasks and applied through a validated changeset. No silent direct mutation.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div style={{ display: "grid", gap: 8 }}>
        <div className="field">
          <label htmlFor="insp-element">Selected element</label>
          <select id="insp-element" className="select" defaultValue="hero">
            <option value="hero">Hero section</option>
            <option value="cta">Primary button</option>
            <option value="contact">Contact section</option>
            <option value="page">Page root</option>
          </select>
        </div>
        {fields.map((field) => (
          <div key={field.label} className="field">
            <label htmlFor={`insp-${field.label}`}>{field.label}</label>
            {field.type === "select" ? (
              <select id={`insp-${field.label}`} className="select" value={field.value} onChange={(event) => field.set(event.target.value)}>
                {(field.options ?? []).map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            ) : (
              <input id={`insp-${field.label}`} className="input" type={field.type} value={field.value} onChange={(event) => field.set(event.target.value)} />
            )}
          </div>
        ))}
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={visibleDesktop} onChange={(event) => setVisibleDesktop(event.target.checked)} /> Visible desktop
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            <input type="checkbox" checked={visibleMobile} onChange={(event) => setVisibleMobile(event.target.checked)} /> Visible mobile
          </label>
        </div>
      </div>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void queueChange()}>
        {busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} Queue property change
      </button>
    </div>
  );
}
