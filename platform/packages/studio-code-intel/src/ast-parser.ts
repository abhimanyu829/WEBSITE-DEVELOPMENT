import ts from "typescript";

export interface AstImport {
  source: string;
  names: string[];
  typeOnly: boolean;
}

export interface AstExport {
  name: string;
  kind: "function" | "class" | "variable" | "interface" | "type" | "enum" | "default" | "re-export" | "unknown";
}

export interface AstAnalysis {
  path: string;
  parsed: boolean;
  syntaxErrors: number;
  imports: AstImport[];
  exports: AstExport[];
  components: string[];
  hooks: string[];
  jsxElements: string[];
  hasClientDirective: boolean;
  lineCount: number;
}

const MAX_AST_BYTES = 350_000;

function scriptKindFor(path: string): ts.ScriptKind {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((modifier) => modifier.kind === kind));
}

/**
 * Parses JavaScript/TypeScript with the real TypeScript compiler AST.
 * Bounded by file size so malformed/oversized files cannot exhaust CPU or memory.
 * The source is parsed only — never executed.
 */
export function parseTypeScriptFile(path: string, content: string): AstAnalysis {
  const lines = content.split(/\r?\n/);
  const base: AstAnalysis = {
    path,
    parsed: false,
    syntaxErrors: 0,
    imports: [],
    exports: [],
    components: [],
    hooks: [],
    jsxElements: [],
    hasClientDirective: /^\s*["']use client["']/.test(content),
    lineCount: lines.length,
  };
  if (content.length > MAX_AST_BYTES) return base;
  let sourceFile: ts.SourceFile;
  try {
    sourceFile = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, scriptKindFor(path));
  } catch {
    return base;
  }
  // parseDiagnostics is internal but stable on SourceFile; use a guarded accessor without `any`.
  const diagnostics = (sourceFile as ts.SourceFile & { parseDiagnostics?: unknown[] }).parseDiagnostics;
  base.parsed = true;
  base.syntaxErrors = Array.isArray(diagnostics) ? diagnostics.length : 0;

  const importSet = new Map<string, AstImport>();
  const exportMap = new Map<string, AstExport>();
  const components = new Set<string>();
  const hooks = new Set<string>();
  const jsx = new Set<string>();

  const addImport = (moduleSpecifier: string, names: string[], typeOnly: boolean) => {
    if (!moduleSpecifier) return;
    const existing = importSet.get(moduleSpecifier);
    if (existing) {
      existing.typeOnly = existing.typeOnly && typeOnly;
      for (const name of names) if (!existing.names.includes(name)) existing.names.push(name);
    } else {
      importSet.set(moduleSpecifier, { source: moduleSpecifier, names: [...names], typeOnly });
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const names: string[] = [];
      if (node.importClause) {
        if (node.importClause.name) names.push("default");
        const bindings = node.importClause.namedBindings;
        if (bindings) {
          if (ts.isNamespaceImport(bindings)) names.push("*");
          else for (const element of bindings.elements) names.push(element.name.text);
        }
        addImport(node.moduleSpecifier.text, names, Boolean(node.importClause.isTypeOnly));
      } else {
        addImport(node.moduleSpecifier.text, [], false);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      exportMap.set(`reexport:${node.moduleSpecifier.text}`, { name: node.moduleSpecifier.text, kind: "re-export" });
      addImport(node.moduleSpecifier.text, [], Boolean(node.isTypeOnly));
    }
    const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(node, ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      if (name && /^[A-Z]/.test(name)) components.add(name);
      if (exported) exportMap.set(name, { name, kind: isDefault ? "default" : "function" });
    } else if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text;
      if (name && /^[A-Z]/.test(name)) components.add(name);
      if (exported) exportMap.set(name, { name, kind: isDefault ? "default" : "class" });
    } else if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          const name = declaration.name.text;
          if (/^[A-Z]/.test(name)) components.add(name);
          if (exported) exportMap.set(name, { name, kind: "variable" });
        }
      }
    } else if (ts.isInterfaceDeclaration(node) && exported) {
      exportMap.set(node.name.text, { name: node.name.text, kind: "interface" });
    } else if (ts.isTypeAliasDeclaration(node) && exported) {
      exportMap.set(node.name.text, { name: node.name.text, kind: "type" });
    } else if (ts.isEnumDeclaration(node) && exported) {
      exportMap.set(node.name.text, { name: node.name.text, kind: "enum" });
    } else if (ts.isExportAssignment(node)) {
      exportMap.set("default", { name: "default", kind: "default" });
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^use[A-Z]/.test(node.expression.text)) {
      hooks.add(node.expression.text);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (ts.isIdentifier(tag) && /^[A-Z]/.test(tag.text)) jsx.add(tag.text);
      else if (ts.isIdentifier(tag) && tag.text === "a" && node.attributes.properties.some((prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "href")) {
        const hrefAttr = node.attributes.properties.find((prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "href");
        if (hrefAttr && ts.isJsxAttribute(hrefAttr) && hrefAttr.initializer && ts.isStringLiteral(hrefAttr.initializer)) {
          // Navigation targets are collected as JSX links by route discovery; no raw source is extracted.
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  base.imports = Array.from(importSet.values());
  base.exports = Array.from(exportMap.values());
  base.components = Array.from(components);
  base.hooks = Array.from(hooks);
  base.jsxElements = Array.from(jsx);
  return base;
}

export function isJavaScriptTypeScriptPath(path: string): boolean {
  return /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/i.test(path);
}

/** Lightweight HTML/CSS structure extraction (no code execution). */
export function extractMarkupStructure(path: string, content: string): { ids: string[]; classes: string[]; cssVariables: Record<string, string>; componentHooks: string[] } {
  const ids = new Set<string>();
  const classes = new Set<string>();
  const cssVariables: Record<string, string> = {};
  const componentHooks = new Set<string>();
  const lower = path.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    for (const match of content.matchAll(/\bid=["']([^"']+)["']/gi)) ids.add(match[1] ?? "");
    for (const match of content.matchAll(/\bclass=["']([^"']+)["']/gi)) for (const part of (match[1] ?? "").split(/\s+/)) if (part) classes.add(part);
    for (const match of content.matchAll(/\bdata-(?:component|section|edit)=["']([^"']+)["']/gi)) componentHooks.add(match[1] ?? "");
  }
  if (lower.endsWith(".css") || lower.endsWith(".scss") || lower.endsWith(".html")) {
    for (const match of content.matchAll(/(--[a-zA-Z0-9_-]{1,60})\s*:\s*([^;}]+)/g)) cssVariables[match[1]!] = (match[2] ?? "").trim().slice(0, 120);
  }
  return { ids: Array.from(ids).slice(0, 200), classes: Array.from(classes).slice(0, 200), cssVariables, componentHooks: Array.from(componentHooks).slice(0, 100) };
}
