"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ComposerReview } from "./ComposerReview";
import { AlertTriangle, ChevronDown, ChevronRight, FileCode2, Folder, Loader2, MessageSquare, RefreshCw, Search, ShieldAlert } from "lucide-react";

interface SourceTreeNode {
  name: string;
  path: string;
  type: "file" | "folder";
  children?: SourceTreeNode[];
  bytes?: number;
  version?: number;
  updatedAt?: string;
  language?: string;
  changed?: boolean;
}

interface SourceFileResponse {
  projectId: string;
  path: string;
  language: string;
  lines: Array<{ number: number; text: string }>;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  redacted: boolean;
  redactionKinds: string[];
  version: number | null;
  updatedAt: string | null;
  changed: boolean;
}

interface SourceSearchResponse {
  projectId: string;
  query: string;
  matches: Array<{ path: string; line: number; column: number; preview: string }>;
  total: number;
  truncated: boolean;
  filesMatched: string[];
}

interface SourceTreeResponse {
  projectId: string;
  tree: SourceTreeNode[];
  files: Array<{ path: string; changed: boolean }>;
  changedFiles: string[];
  excludedSensitiveCount: number;
}

const KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "import", "from", "export", "default", "class", "interface", "type", "async", "await", "new", "try", "catch", "throw", "extends", "implements", "public", "private", "readonly", "true", "false", "null", "undefined", "select", "where", "create", "table", "insert", "update", "delete", "alter", "index", "primary", "key", "not", "references", "describe", "test", "expect", "it",
]);

function tokenColor(token: string): string {
  if (token.startsWith("//") || token.startsWith("/*") || token.startsWith("#") || token.startsWith("--")) return "#7f8c9f";
  if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) return "#a5d6a7";
  if (token.startsWith("<")) return "#82aaff";
  if (/^\d/.test(token)) return "#f7b267";
  if (KEYWORDS.has(token)) return "#c792ea";
  return "inherit";
}

/** Deterministic lightweight syntax highlighting without dangerouslySetInnerHTML. */
function highlightLine(line: string, language: string): ReactNode[] {
  if (line.length === 0) return [""];
  if (line.length > 2400) return [line];
  const isMarkup = language === "html" || language === "xml" || language === "jsx" || language === "tsx";
  const pattern = /(\/\/.*$|\/\*.*?\*\/|--.*$|#[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|<\/?[A-Za-z][^>]*>|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let index = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) out.push(line.slice(lastIndex, match.index));
    const token = match[0];
    let color = tokenColor(token);
    if (isMarkup && token.startsWith("<")) color = "#82aaff";
    if (language === "json" && (token.startsWith('"') || token.startsWith("'"))) color = "#a5d6a7";
    out.push(
      <span key={`${index}-${match.index}`} style={{ color }}>
        {token}
      </span>,
    );
    lastIndex = match.index + token.length;
    index += 1;
  }
  if (lastIndex < line.length) out.push(line.slice(lastIndex));
  return out;
}

function TreeNode({
  node,
  depth,
  activePath,
  onOpen,
}: {
  node: SourceTreeNode;
  depth: number;
  activePath: string | null;
  onOpen: (path: string, line?: number) => void;
}) {
  const [open, setOpen] = useState(depth < 1);
  if (node.type === "folder") {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          style={{ display: "flex", alignItems: "center", gap: 6, width: "100%", padding: "4px 6px", paddingLeft: 6 + depth * 12, background: "none", border: 0, color: "var(--muted)", fontSize: 12, cursor: "pointer", textAlign: "left" }}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Folder size={12} />
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{node.name}</span>
        </button>
        {open && (node.children ?? []).map((child) => (
          <TreeNode key={child.path} node={child} depth={depth + 1} activePath={activePath} onOpen={onOpen} />
        ))}
      </div>
    );
  }
  const active = activePath === node.path;
  return (
    <button
      type="button"
      onClick={() => onOpen(node.path)}
      title={node.path}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        width: "100%",
        padding: "4px 6px",
        paddingLeft: 18 + depth * 12,
        background: active ? "rgba(255,255,255,.07)" : "none",
        border: 0,
        borderRadius: 6,
        color: active ? "var(--ink, #fff)" : "var(--muted)",
        fontSize: 12,
        cursor: "pointer",
        textAlign: "left",
      }}
    >
      <FileCode2 size={12} />
      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{node.name}</span>
      {node.changed && <span className="changed-dot" title="Changed since template baseline" />}
    </button>
  );
}

export function EditorSourceExplorer({
  projectId,
  refreshKey = 0,
  onAskSelection,
  onWorkspaceChanged,
}: {
  projectId: string;
  refreshKey?: number;
  onAskSelection?: (prompt: string) => void;
  onWorkspaceChanged?: () => void;
}) {
  const [tree, setTree] = useState<SourceTreeResponse | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<SourceSearchResponse | null>(null);
  const [file, setFile] = useState<SourceFileResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<{ path: string; anchor: number; end: number } | null>(null);

  const loadTree = useCallback(async () => {
    setTreeLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/source`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not load the read-only source tree.");
        return;
      }
      setTree(json.data as SourceTreeResponse);
    } catch {
      setError("Network error while loading project source.");
    } finally {
      setTreeLoading(false);
    }
  }, [projectId]);

  const openFile = useCallback(async (path: string, line?: number) => {
    setFileLoading(true);
    setError(null);
    try {
      const startLine = line ? Math.max(1, line - 40) : undefined;
      const params = new URLSearchParams({ path });
      if (startLine) params.set("startLine", String(startLine));
      if (line) params.set("endLine", String(line + 80));
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/source?${params.toString()}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not read this file.");
        return;
      }
      const next = json.data as SourceFileResponse;
      setFile(next);
      setSelection(line ? { path: next.path, anchor: line, end: line } : null);
    } catch {
      setError("Network error while reading this file.");
    } finally {
      setFileLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadTree();
  }, [loadTree, refreshKey]);

  useEffect(() => {
    if (file) void openFile(file.path);
    // Only reload the open file when the project content refresh key changes.
  }, [refreshKey]);

  useEffect(() => {
    setFile(null);
    setSelection(null);
    setSearchResult(null);
    setError(null);
  }, [projectId]);

  async function runSearch(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResult(null);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/source?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Search failed.");
        return;
      }
      setSearchResult(json.data as SourceSearchResponse);
    } catch {
      setError("Network error while searching project source.");
    } finally {
      setSearching(false);
    }
  }

  function selectLine(lineNumber: number) {
    if (!file) return;
    setSelection((current) => {
      if (!current || current.path !== file.path) return { path: file.path, anchor: lineNumber, end: lineNumber };
      if (current.anchor === lineNumber && current.end === lineNumber) return null;
      return { path: file.path, anchor: current.anchor, end: lineNumber };
    });
  }

  const selectedRange = useMemo(() => {
    if (!selection || !file || selection.path !== file.path) return null;
    const start = Math.min(selection.anchor, selection.end);
    const end = Math.max(selection.anchor, selection.end);
    return { start, end };
  }, [selection, file]);

  const selectedText = useMemo(() => {
    if (!selectedRange || !file) return "";
    return file.lines
      .filter((line) => line.number >= selectedRange.start && line.number <= selectedRange.end)
      .map((line) => line.text)
      .join("\n")
      .slice(0, 1600);
  }, [selectedRange, file]);

  function askSelection() {
    if (!file || !selectedRange || !onAskSelection) return;
    const snippet = selectedText ? `\n\n${selectedText}` : "";
    onAskSelection(`In ${file.path} lines ${selectedRange.start}-${selectedRange.end}, please update this selection:${snippet}`);
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <form onSubmit={(event) => void runSearch(event)} style={{ display: "flex", gap: 6 }}>
        <div style={{ position: "relative", flex: 1 }}>
          <Search size={12} style={{ position: "absolute", left: 9, top: 10, color: "var(--muted)" }} />
          <input
            className="input"
            style={{ paddingLeft: 28, height: 32, fontSize: 12 }}
            placeholder="Search source…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search project source"
          />
        </div>
        <button type="submit" className="btn btn-ghost btn-sm" disabled={searching} aria-label="Run source search">
          {searching ? <Loader2 size={12} className="spin" /> : <Search size={12} />}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadTree()} aria-label="Refresh source tree">
          <RefreshCw size={12} />
        </button>
      </form>

      {error && (
        <div className="studio-banner error" role="alert" style={{ marginTop: 0 }}>
          <AlertTriangle size={13} />
          <span>{error}</span>
        </div>
      )}

      {searchResult && (
        <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 8, maxHeight: 180, overflow: "auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--muted)", marginBottom: 6 }}>
            <span>{searchResult.total} match{searchResult.total === 1 ? "" : "es"}{searchResult.truncated ? " (truncated)" : ""}</span>
            <button type="button" className="btn btn-ghost btn-sm" style={{ height: 22, padding: "0 8px", fontSize: 10.5 }} onClick={() => setSearchResult(null)}>Clear</button>
          </div>
          {searchResult.matches.length === 0 ? (
            <p className="faint" style={{ fontSize: 12, margin: 0 }}>No matches found.</p>
          ) : (
            <div style={{ display: "grid", gap: 4 }}>
              {searchResult.matches.map((match, index) => (
                <button
                  key={`${match.path}-${match.line}-${match.column}-${index}`}
                  type="button"
                  onClick={() => void openFile(match.path, match.line)}
                  style={{ textAlign: "left", background: "rgba(255,255,255,.03)", border: "1px solid transparent", borderRadius: 6, padding: "5px 7px", cursor: "pointer", color: "inherit" }}
                >
                  <span className="mono" style={{ fontSize: 10.5, color: "#9db4ff" }}>{match.path}:{match.line}</span>
                  <div className="faint" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{match.preview}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 6, maxHeight: 190, overflow: "auto" }}>
        {treeLoading ? (
          <div className="faint" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, padding: 6 }}>
            <Loader2 size={12} className="spin" /> Loading source tree…
          </div>
        ) : !tree ? (
          <p className="faint" style={{ fontSize: 12, padding: 6 }}>Source tree unavailable.</p>
        ) : tree.tree.length === 0 ? (
          <p className="faint" style={{ fontSize: 12, padding: 6 }}>No readable source files yet.</p>
        ) : (
          <>
            {tree.tree.map((node) => (
              <TreeNode key={node.path} node={node} depth={0} activePath={file?.path ?? null} onOpen={(path) => void openFile(path)} />
            ))}
            <div className="faint" style={{ fontSize: 10.5, padding: "6px 6px 2px", display: "flex", alignItems: "center", gap: 5 }}>
              <ShieldAlert size={11} />
              Read-only · {tree.changedFiles.length} changed · {tree.excludedSensitiveCount} secret file(s) hidden
            </div>
          </>
        )}
      </div>

      <div style={{ border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
        {fileLoading ? (
          <div className="faint" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, padding: 12 }}>
            <Loader2 size={12} className="spin" /> Loading file…
          </div>
        ) : !file ? (
          <div className="faint" style={{ fontSize: 12, padding: 14 }}>Select a file to inspect its read-only source. Secret and environment files are never exposed.</div>
        ) : (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", padding: "8px 10px", borderBottom: "1px solid var(--border)", fontSize: 11 }}>
              <span className="mono" style={{ color: "#cfd8ff", flex: 1, minWidth: 120, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.path}</span>
              <span className="badge">{file.language}</span>
              {file.version !== null && <span className="badge">v{file.version}</span>}
              {file.changed && <span className="badge info">changed</span>}
              {file.redacted && <span className="badge warn" title={`Redacted: ${file.redactionKinds.join(", ")}`}>secrets redacted</span>}
              {!file.redacted && !file.truncated && file.lines.length > 0 && file.content.length <= 7900 && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                  setSelection({ path: file.path, anchor: file.startLine, end: file.endLine }); setEditing(true);
                }}>Edit file</button>
              )}
            </div>
            {selectedRange && !file.redacted && <div onKeyDown={e => { if (e.key === "Escape") setEditing(false); }}>
              <button type="button" className="btn btn-sm" onClick={() => setEditing(!editing)}>{editing ? "Close inline edit" : "Inline edit · Ctrl/⌘ K"}</button>
              {editing && <ComposerReview key={`${file.path}:${selectedRange.start}:${selectedRange.end}:${refreshKey}`} projectId={projectId} disabled={fileLoading}
                selection={{ file_path: file.path, line_start: selectedRange.start, line_end: selectedRange.end,
                  current_content: file.lines.filter(l => l.number >= selectedRange.start && l.number <= selectedRange.end).map(l => l.text).join("\n") }}
                onApplied={() => { setEditing(false); setSelection(null); onWorkspaceChanged?.(); }} />}
            </div>}
            <div onKeyDown={e => {
              if (selectedRange && !file.redacted && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
                e.preventDefault(); e.stopPropagation(); setEditing(true);
              }
            }} className="code-view" style={{ maxHeight: 320, overflow: "auto", padding: "8px 0", margin: 0, borderRadius: 0 }} role="region" aria-label={`Read-only source for ${file.path}`}>
              {file.lines.map((line) => {
                const inRange = selectedRange ? line.number >= selectedRange.start && line.number <= selectedRange.end : false;
                return (
                  <button
                    key={line.number}
                    type="button"
                    onClick={() => selectLine(line.number)}
                    title="Select line for AI selection mapping"
                    style={{
                      display: "flex",
                      width: "100%",
                      gap: 10,
                      background: inRange ? "rgba(126,169,255,.14)" : "transparent",
                      border: 0,
                      padding: "0 10px",
                      color: "inherit",
                      font: "inherit",
                      textAlign: "left",
                      cursor: "pointer",
                      whiteSpace: "pre",
                    }}
                  >
                    <span style={{ width: 36, flex: "0 0 36px", textAlign: "right", color: "var(--muted)", opacity: 0.65, userSelect: "none" }}>{line.number}</span>
                    <span style={{ flex: 1 }}>{highlightLine(line.text, file.language)}</span>
                  </button>
                );
              })}
              {file.truncated && <div className="faint" style={{ fontSize: 11, padding: "6px 12px" }}>File truncated at {file.endLine} of {file.totalLines} lines.</div>}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", padding: "8px 10px", borderTop: "1px solid var(--border)", fontSize: 11 }}>
              <span className="faint">
                {selectedRange ? `Selected lines ${selectedRange.start}-${selectedRange.end}` : "Click a line (then another) to map a selection"}
              </span>
              {onAskSelection && (
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 9px", fontSize: 11 }} disabled={!selectedRange} onClick={askSelection}>
                  <MessageSquare size={11} /> Ask AI
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
