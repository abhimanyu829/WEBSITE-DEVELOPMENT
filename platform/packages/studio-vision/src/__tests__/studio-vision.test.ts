import { describe, expect, it } from "vitest";
import {
  analyzeBackgroundCss,
  buildDomSnapshot,
  buildPreviewTextCorpus,
  capturePreviewArtifacts,
  checkDarkBackground,
  checkHeaderInteractivity,
  checkTextAbsent,
  checkTextPresent,
  createStaticHeadlessBrowser,
  extractQuotedStringTexts,
  extractVisibleText,
  hasAboutSection,
  isDarkPixel,
  meanLuminance,
  parseCssColor,
  pixelLuminance,
  relativeLuminance,
} from "../index";

const WHITE_HTML = `<!doctype html><html><head><title>Forma</title><style>:root{--bg:#ffffff;--ink:#111}:root{--bg:#fff}body{margin:0;background:var(--bg)}.card{background:#fff}section{padding:20px}</style></head><body><header><button>Menu</button><a href="#">Brand</a></header><section class="card"><h1>Forma</h1></section></body></html>`;

describe("studio vision pixel and background checks", () => {
  it("computes pixel luminance and dark-background pass/fail thresholds", () => {
    const black = parseCssColor("#000000")!;
    const white = parseCssColor("#ffffff")!;
    expect(pixelLuminance(black)).toBe(0);
    expect(pixelLuminance(white)).toBeCloseTo(255, 1);
    expect(relativeLuminance(white)).toBeCloseTo(1, 2);
    expect(isDarkPixel(black)).toBe(true);
    expect(isDarkPixel(white)).toBe(false);
    const dark = checkDarkBackground(Array.from({ length: 20 }, () => black));
    expect(dark.passed).toBe(true);
    expect(dark.meanLuminance).toBe(0);
    expect(dark.whiteRatio).toBe(0);
    const light = checkDarkBackground(Array.from({ length: 20 }, () => white));
    expect(light.passed).toBe(false);
    expect(light.whiteRatio).toBe(1);
    expect(light.reasons.length).toBeGreaterThan(0);
    const mixed = checkDarkBackground([...Array.from({ length: 10 }, () => black), ...Array.from({ length: 4 }, () => white)]);
    expect(mixed.passed).toBe(false);
    expect(mixed.largeWhiteBlock).toBe(true);
    expect(meanLuminance([black, white])).toBeCloseTo(127.5, 1);
    expect(parseCssColor("rgb(0, 0, 0)")).toEqual({ r: 0, g: 0, b: 0 });
  });

  it("analyzes white template backgrounds, detects large white blocks and passes after important dark override", () => {
    const white = analyzeBackgroundCss({ html: WHITE_HTML });
    expect(white.effectiveBackgroundHex).toBe("#ffffff");
    expect(white.meanLuminance).toBeGreaterThan(200);
    expect(white.whiteBlocks.length).toBeGreaterThan(0);
    expect(white.hasImportantDarkOverride).toBe(false);
    const fixed = WHITE_HTML.replace("</head>", `<style id="studio-theme-overrides">:root{--bg:#000000 !important}html,body,main,section,.card{background-color:#000000 !important}</style></head>`).replace(":root{--bg:#fff}", ":root{--bg:#000000}").replace("background:var(--bg)", "background:#000");
    const dark = analyzeBackgroundCss({ html: fixed });
    expect(dark.hasImportantDarkOverride).toBe(true);
    expect(dark.effectiveBackgroundHex).toBe("#000000");
    expect(dark.meanLuminance).toBeLessThan(40);
    expect(dark.whiteBlocks).toEqual([]);
    expect(checkDarkBackground(dark.pixels).passed).toBe(true);
  });

  it("checks visible text, quoted compiled asset text, header clickability and About section", () => {
    const html = `<html><head><title>Forma</title></head><body><header><button>Menu</button><a href="javascript:void(0)">Bad</a></header><h1>Forma studio</h1><section id="about"><h2>About</h2></section></body></html>`;
    expect(extractVisibleText(html)).toContain("Forma studio");
    expect(checkTextPresent(html, "forma").passed).toBe(true);
    expect(checkTextAbsent(html, "forma").passed).toBe(false);
    const header = checkHeaderInteractivity(html);
    expect(header.passed).toBe(false);
    expect(header.issues.length).toBeGreaterThan(0);
    const fixed = html.replace("<button>Menu</button>", `<button type="button" onclick="window.scrollTo({top:0})">Menu</button>`).replace('href="javascript:void(0)"', 'href="#about"');
    expect(checkHeaderInteractivity(fixed).passed).toBe(true);
    expect(hasAboutSection(html)).toBe(true);
    expect(hasAboutSection("<html><body><h1>Home</h1></body></html>")).toBe(false);
    const corpus = buildPreviewTextCorpus([{ path: "index.html", content: "<html><body><div id='root'></div></body></html>" }, { path: "assets/js/app.mjs", content: 'const brand="abhibhi";const x="Forma";' }]);
    expect(corpus).toContain("abhibhi");
    expect(extractQuotedStringTexts('const x="Forma";const y="abhibhi";')).toContain("abhibhi");
  });

  it("builds deterministic DOM snapshots, screenshots and internal-only browser navigation", async () => {
    const browser = createStaticHeadlessBrowser({
      html: WHITE_HTML,
      files: [
        { path: "index.html", content: WHITE_HTML },
        { path: "about.html", content: "<html><head><title>About</title></head><body><h1>About us</h1></body></html>" },
      ],
    });
    const dom = await browser.inspectDom({ selector: "h1" });
    expect(dom.title).toBe("Forma");
    expect(dom.elements.some((e) => e.text.includes("Forma"))).toBe(true);
    const shot = await browser.screenshot({ viewport: "mobile" });
    expect(shot.width).toBe(375);
    expect(shot.height).toBe(812);
    expect(shot.dominantColor).toBe("#ffffff");
    expect(await browser.goto("/about")).toMatchObject({ ok: true });
    await expect(browser.goto("https://evil.com")).rejects.toThrow(/External navigation/);
    await expect(browser.goto("../secret")).rejects.toThrow(/External navigation/);
    const click = await browser.click("header button");
    expect(click.clicked).toBe(false);
    const artifacts = await capturePreviewArtifacts({ html: WHITE_HTML, files: [{ path: "index.html", content: WHITE_HTML }] });
    expect(artifacts.refs).toHaveLength(2);
    expect(artifacts.refs[0]).toMatch(/^screenshot:\/\/desktop\//);
    expect(buildDomSnapshot({ html: WHITE_HTML }).background.effectiveBackgroundHex).toBe("#ffffff");
  });
});
