export interface Rgb {
  r: number;
  g: number;
  b: number;
}

const NAMED: Record<string, string> = {
  white: "#ffffff",
  black: "#000000",
  transparent: "transparent",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  ivory: "#fffff0",
  cream: "#fffdd0",
};

export function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0)));
}

export function parseCssColor(input: string | null | undefined): Rgb | null {
  if (!input) return null;
  let value = input.trim().toLowerCase();
  if (!value || value === "transparent" || value === "inherit" || value === "initial" || value === "unset") return null;
  if (value.startsWith("var(")) return null;
  if (NAMED[value]) value = NAMED[value]!;
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3 || raw.length === 4) {
      return {
        r: parseInt(raw[0]! + raw[0]!, 16),
        g: parseInt(raw[1]! + raw[1]!, 16),
        b: parseInt(raw[2]! + raw[2]!, 16),
      };
    }
    if (raw.length === 6 || raw.length === 8) {
      return {
        r: parseInt(raw.slice(0, 2), 16),
        g: parseInt(raw.slice(2, 4), 16),
        b: parseInt(raw.slice(4, 6), 16),
      };
    }
  }
  const rgb = /^rgba?\(\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*[, ]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$/.exec(value);
  if (rgb) {
    const alpha = rgb[4] !== undefined ? Number(rgb[4]) : 1;
    if (alpha === 0) return null;
    return { r: clampByte(Number(rgb[1])), g: clampByte(Number(rgb[2])), b: clampByte(Number(rgb[3])) };
  }
  return null;
}

export function rgbToHex(color: Rgb): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
}

/** Perceived luminance (0–255) suitable for background dark/light checks. */
export function pixelLuminance(color: Rgb): number {
  return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

export function relativeLuminance(color: Rgb): number {
  const transform = (channel: number) => {
    const srgb = clampByte(channel) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * transform(color.r) + 0.7152 * transform(color.g) + 0.0722 * transform(color.b);
}

export function meanRgb(pixels: Rgb[]): Rgb {
  if (pixels.length === 0) return { r: 0, g: 0, b: 0 };
  const sum = pixels.reduce((acc, p) => ({ r: acc.r + p.r, g: acc.g + p.g, b: acc.b + p.b }), { r: 0, g: 0, b: 0 });
  return { r: sum.r / pixels.length, g: sum.g / pixels.length, b: sum.b / pixels.length };
}

export function meanLuminance(pixels: Rgb[]): number {
  return pixelLuminance(meanRgb(pixels));
}

export function isWhitePixel(color: Rgb, threshold = 230): boolean {
  return pixelLuminance(color) >= threshold;
}

export function isDarkPixel(color: Rgb, threshold = 40): boolean {
  return pixelLuminance(color) < threshold;
}

export interface DarkBackgroundCheck {
  passed: boolean;
  dark: boolean;
  meanLuminance: number;
  meanRgb: Rgb;
  dominantColor: string;
  whiteRatio: number;
  largeWhiteBlock: boolean;
  reasons: string[];
  sampleCount: number;
}

/**
 * Verifies that sampled background pixels are dark (average perceived
 * luminance < 40) and that no large white regions remain.
 */
export function checkDarkBackground(
  pixels: Rgb[],
  options: { maxLuminance?: number; maxWhiteRatio?: number; whitePixelThreshold?: number; minSamples?: number } = {},
): DarkBackgroundCheck {
  const maxLuminance = options.maxLuminance ?? 40;
  const maxWhiteRatio = options.maxWhiteRatio ?? 0.12;
  const whitePixelThreshold = options.whitePixelThreshold ?? 230;
  const reasons: string[] = [];
  const minSamples = options.minSamples ?? 1;
  if (pixels.length < minSamples) {
    return { passed: false, dark: false, meanLuminance: 255, meanRgb: { r: 255, g: 255, b: 255 }, dominantColor: "#ffffff", whiteRatio: 1, largeWhiteBlock: false, reasons: ["No background pixel samples were captured."], sampleCount: pixels.length };
  }
  const mean = meanRgb(pixels);
  const luminance = pixelLuminance(mean);
  const whitePixels = pixels.filter((p) => isWhitePixel(p, whitePixelThreshold)).length;
  const whiteRatio = whitePixels / pixels.length;
  const dark = luminance < maxLuminance && whiteRatio <= maxWhiteRatio;
  if (luminance >= maxLuminance) reasons.push(`Average background luminance ${luminance.toFixed(1)} is not below ${maxLuminance}.`);
  if (whiteRatio > maxWhiteRatio) reasons.push(`${Math.round(whiteRatio * 100)}% of sampled background regions remain white (limit ${Math.round(maxWhiteRatio * 100)}%).`);
  return {
    passed: dark,
    dark,
    meanLuminance: luminance,
    meanRgb: mean,
    dominantColor: rgbToHex(mean),
    whiteRatio,
    largeWhiteBlock: whiteRatio > maxWhiteRatio,
    reasons,
    sampleCount: pixels.length,
  };
}

export const evaluateBackgroundPixels = checkDarkBackground;

export interface BackgroundCssAnalysis {
  effectiveBackground: Rgb;
  effectiveBackgroundHex: string;
  meanLuminance: number;
  whiteRatio: number;
  pixels: Rgb[];
  whiteBlocks: string[];
  hasImportantDarkOverride: boolean;
  rootVars: Record<string, string>;
}

interface ParsedRule {
  selector: string;
  declarations: Record<string, { value: string; important: boolean }>;
  order: number;
}

function extractCssSources(html: string, cssFiles: Array<{ path: string; content: string }> = []): string[] {
  const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? "");
  return [...blocks, ...cssFiles.map((f) => f.content)];
}

function parseRules(cssSources: string[]): ParsedRule[] {
  const rules: ParsedRule[] = [];
  let order = 0;
  for (const css of cssSources) {
    const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(cleaned))) {
      const selector = (match[1] ?? "").trim();
      const body = match[2] ?? "";
      if (!selector || selector.startsWith("@")) continue;
      const declarations: Record<string, { value: string; important: boolean }> = {};
      for (const decl of body.split(";")) {
        const idx = decl.indexOf(":");
        if (idx < 0) continue;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        if (!prop) continue;
        let value = decl.slice(idx + 1).trim();
        const important = /!important\s*$/i.test(value);
        value = value.replace(/!important\s*$/i, "").trim();
        declarations[prop] = { value, important };
      }
      for (const part of selector.split(",")) {
        const clean = part.trim();
        if (clean) rules.push({ selector: clean, declarations, order: order++ });
      }
    }
  }
  return rules;
}

function resolveCssValue(value: string, vars: Record<string, string>, depth = 0): string {
  if (depth > 4) return value;
  const varMatch = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/.exec(value.trim());
  if (varMatch) {
    const replacement = vars[varMatch[1]!] ?? varMatch[2];
    if (replacement) return resolveCssValue(replacement, vars, depth + 1);
    return "";
  }
  const embedded = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/.exec(value);
  if (embedded) {
    const replacement = vars[embedded[1]!];
    if (replacement) return resolveCssValue(value.replace(embedded[0], replacement), vars, depth + 1);
  }
  return value;
}

function declarationColor(declarations: Record<string, { value: string; important: boolean }>, vars: Record<string, string>, propNames: string[]): { rgb: Rgb | null; important: boolean; value: string } {
  for (const prop of propNames) {
    const decl = declarations[prop];
    if (!decl) continue;
    const resolved = resolveCssValue(decl.value, vars);
    if (/gradient\(/i.test(resolved)) {
      const colorStop = /#[0-9a-f]{3,6}\b|rgba?\([^)]+\)/i.exec(resolved)?.[0];
      if (colorStop) return { rgb: parseCssColor(colorStop), important: decl.important, value: resolved };
      continue;
    }
    const rgb = parseCssColor(resolved.split(/\s+/)[0] ?? resolved);
    if (rgb) return { rgb, important: decl.important, value: resolved };
  }
  return { rgb: null, important: false, value: "" };
}

function selectorTargetsImportantBackground(selector: string): boolean {
  const lower = selector.toLowerCase();
  return /(^|,)\s*(html|body|main|section|\*|:root)\b/.test(lower) || /\[data-section|\.(hero|page|card|product|panel|section|case|quote)/.test(lower);
}

/**
 * Deterministically analyzes HTML/CSS sources to estimate rendered background
 * colors (used when no real headless browser is available in the sandbox).
 * Supports CSS variables, inline styles, style blocks, external CSS files and
 * later !important overrides (as injected by the Studio theme override).
 */
export function analyzeBackgroundCss(input: { html: string; cssFiles?: Array<{ path: string; content: string }> }): BackgroundCssAnalysis {
  const cssSources = extractCssSources(input.html, input.cssFiles ?? []);
  const rules = parseRules(cssSources);
  const rootVars: Record<string, string> = {};
  for (const rule of rules) {
    if (!rule.selector.includes(":root") && rule.selector !== "html") continue;
    for (const [prop, decl] of Object.entries(rule.declarations)) {
      if (prop.startsWith("--")) rootVars[prop] = resolveCssValue(decl.value, rootVars);
    }
  }
  // Inline style custom properties/background on html/body.
  const inlineStyles = [...input.html.matchAll(/<(?:html|body)\b[^>]*\bstyle=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1] ?? "");
  let bodyBg: Rgb | null = null;
  let bodyImportant = false;
  let hasImportantDarkOverride = false;
  let importantOverrideColor: Rgb | null = null;
  const whiteBlocks: string[] = [];

  for (const rule of rules) {
    const selector = rule.selector.toLowerCase();
    const isRoot = selector === ":root" || selector === "html";
    if (isRoot) {
      for (const [prop, decl] of Object.entries(rule.declarations)) {
        if (prop.startsWith("--")) rootVars[prop] = resolveCssValue(decl.value, rootVars);
      }
    }
    const bg = declarationColor(rule.declarations, rootVars, ["background-color", "background"]);
    if (bg.rgb) {
      if (bg.important && selectorTargetsImportantBackground(rule.selector)) {
        if (pixelLuminance(bg.rgb) < 40) {
          hasImportantDarkOverride = true;
          importantOverrideColor = bg.rgb;
        } else if (isWhitePixel(bg.rgb)) {
          // An important white override should still count as white.
          hasImportantDarkOverride = false;
        }
      }
      const isBodyTarget = /(^|[\s,>])(body|html)(?:$|[\s,.:#\[])/.test(selector) || selector === ":root" || selector === "html";
      if (isBodyTarget) {
        if (!bodyBg || bg.important || !bodyImportant) {
          bodyBg = bg.rgb;
          bodyImportant = bg.important;
        }
      }
    }
  }
  for (const inline of inlineStyles) {
    const bg = /background(?:-color)?\s*:\s*([^;]+)/i.exec(inline);
    if (bg) {
      const rgb = parseCssColor(bg[1]!.trim());
      if (rgb) {
        bodyBg = rgb;
        bodyImportant = /!important/i.test(bg[1]!);
      }
    }
  }
  if (rootVars["--bg"]) {
    const rgb = parseCssColor(resolveCssValue(rootVars["--bg"], rootVars));
    if (rgb && (!bodyBg || hasImportantDarkOverride || !bodyImportant)) {
      // --bg is commonly applied to body via background: var(--bg); if later
      // !important dark override exists, that wins.
      if (!bodyBg) bodyBg = rgb;
    }
  }
  if (!bodyBg) bodyBg = hasImportantDarkOverride && importantOverrideColor ? importantOverrideColor : { r: 255, g: 255, b: 255 };

  // Detect large white section/card backgrounds not overridden by an important dark rule.
  for (const rule of rules) {
    const selector = rule.selector.toLowerCase();
    if (/(body|html|:root)/.test(selector)) continue;
    const bg = declarationColor(rule.declarations, rootVars, ["background-color", "background"]);
    if (!bg.rgb || !isWhitePixel(bg.rgb)) continue;
    if (bg.important && selectorTargetsImportantBackground(rule.selector)) continue;
    if (/(section|main|article|\.(hero|card|product|panel|section|case|quote|products|grid|wrap|page)\b|\[data-section)/.test(selector)) {
      if (!hasImportantDarkOverride) whiteBlocks.push(rule.selector);
    }
  }
  // Body-level white counts as large white block.
  if (isWhitePixel(bodyBg) && !hasImportantDarkOverride) whiteBlocks.unshift("body");

  const effectiveBackground = hasImportantDarkOverride && importantOverrideColor ? importantOverrideColor : bodyBg;
  // Synthetic sampled pixels reflecting the dominant background plus large white regions.
  const pixels: Rgb[] = [];
  const totalSamples = 25;
  const whiteSampleCount = Math.min(totalSamples - 1, whiteBlocks.length * 5);
  for (let i = 0; i < totalSamples; i += 1) {
    if (whiteSampleCount > 0 && i % 5 === 0 && i / 5 < whiteSampleCount / 5 + 1) pixels.push({ r: 255, g: 255, b: 255 });
    else pixels.push(effectiveBackground);
  }
  const mean = meanRgb(pixels);
  const whiteRatio = pixels.filter((p) => isWhitePixel(p)).length / pixels.length;
  return {
    effectiveBackground,
    effectiveBackgroundHex: rgbToHex(effectiveBackground),
    meanLuminance: pixelLuminance(mean),
    whiteRatio,
    pixels,
    whiteBlocks: Array.from(new Set(whiteBlocks)).slice(0, 12),
    hasImportantDarkOverride,
    rootVars,
  };
}
