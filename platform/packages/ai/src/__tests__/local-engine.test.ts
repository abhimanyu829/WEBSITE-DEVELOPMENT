import { describe, expect, it } from "vitest";
import { planWithLocalEngine } from "../local-engine";

const HTML = `<!doctype html><html><head><style>:root{--bg:#f3f2ee;--ink:#0a0a0a;--accent:#0b0bf7;--accent-2:#e8ff47;--radius:22px;--font-display:'Onest',sans-serif}</style></head><body><section data-section="hero"><h1 data-edit="headline">Wear the next wave.</h1><p data-edit="subheadline">Old sub</p><a data-edit="cta-label">Shop now</a></section><section data-section="pricing"><h2 data-edit="section-title">Plans</h2></section><section data-section="about"><p data-edit="footer-note">Made in small runs.</p></section></body></html>`;
const files = [{ path: "index.html", content: HTML }];

describe("Studio Local Engine", () => {
  it("updates colours and headline from one natural language prompt", () => {
    const plan = planWithLocalEngine({ prompt: "Make the accent emerald green and change the headline to Built for motion.", files });
    expect(plan.operations.length).toBeGreaterThanOrEqual(2);
    let out = HTML;
    for (const op of plan.operations) {
      expect(op.op).toBe("replace_in_file");
      if (op.op === "replace_in_file") {
        expect(out).toContain(op.search!);
        out = out.split(op.search!).join(op.replace!);
      }
    }
    expect(out).toContain("--accent:#10b981;");
    expect(out).toContain('<h1 data-edit="headline">Built for motion</h1>');
    expect(plan.message).toContain("headline");
  });

  it("hides and reveals sections using data-section hooks", () => {
    const hide = planWithLocalEngine({ prompt: "Hide the pricing section", files });
    expect(hide.operations).toHaveLength(1);
    expect(hide.operations[0]).toMatchObject({ op: "replace_in_file", replace: '<section data-section="pricing" style="display:none">' });
    const hiddenFiles = [{ path: "index.html", content: HTML.replace('data-section="pricing"', 'data-section="pricing" style="display:none"') }];
    const show = planWithLocalEngine({ prompt: "Show the pricing section", files: hiddenFiles });
    expect(show.operations[0]).toMatchObject({ replace: '<section data-section="pricing">' });
  });

  it("switches fonts, CTA copy and subheadline", () => {
    const plan = planWithLocalEngine({ prompt: "Use a serif font, change the button to Start free and change the subheadline to Ship faster.", files });
    let out = HTML;
    for (const op of plan.operations) {
      if (op.op === "replace_in_file") out = out.split(op.search!).join(op.replace!);
    }
    expect(out).toContain("Georgia");
    expect(out).toContain('<a data-edit="cta-label">Start free</a>');
    expect(out).toContain('<p data-edit="subheadline">Ship faster</p>');
  });

  it("returns a helpful no-op response for unsupported requests", () => {
    const plan = planWithLocalEngine({ prompt: "Build me an iOS app", files });
    expect(plan.operations).toHaveLength(0);
    expect(plan.message).toContain("couldn't map that");
  });

  it("handles a missing index.html gracefully", () => {
    const plan = planWithLocalEngine({ prompt: "Make it blue", files: [{ path: "README.md", content: "hi" }] });
    expect(plan.operations).toEqual([]);
    expect(plan.message).toContain("index.html");
  });
});
