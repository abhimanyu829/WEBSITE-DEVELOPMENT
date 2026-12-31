"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Database, FileCode2, History, ImagePlus, Layers, ListChecks, Loader2, RefreshCw, RotateCcw, Trash2, XCircle } from "lucide-react";
import { EditorSourceExplorer } from "./EditorSourceExplorer";
import { UndoEdit } from "./UndoEdit";
import { StudioHarnessPanel } from "./StudioHarnessPanel";

export type StudioRightTab = "source" | "harness" | "history" | "tasks" | "assets" | "knowledge" | "database" | "files";

interface CheckpointView {
  id: string;
  label: string;
  runId: string | null;
  contentHash: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  diffSummary: Array<{ path: string; status: string; additions: number; deletions: number }>;
  metadata: Record<string, unknown>;
}

interface CheckpointDiff {
  checkpoint: CheckpointView;
  currentContentHash: string;
  files: Array<{ path: string; status: string; additions: number; deletions: number; diff: string; truncated: boolean }>;
}

interface RequirementView {
  id: string;
  runId: string;
  requirementIndex: number;
  description: string;
  targetFiles: string[];
  verificationStatus: string;
  verificationDetail: string | null;
  passed: boolean;
}

interface AssetView {
  id: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: string;
  contentUrl: string;
  createdAt: string;
}

interface KnowledgeView {
  id: string;
  version: number;
  contentHash: string;
  generatedAt: string;
  stale: boolean;
  knowledge: {
    repository: { fileCount: number; totalBytes: number; projectType: string; entryPoints: string[]; configFiles: string[] };
    frameworks: { detected: string[]; frontend: string | null; backend: string | null; testing: string[]; auth: string[]; database: string[] };
    routes: Array<{ path: string; file: string; kind: string }>;
    components: string[];
    database: { models: string[]; migrations: string[]; envRequirements: string[] };
    tests: { files: string[] };
    backend: { files: string[] };
    auth: { files: string[] };
  };
}

interface ConnectionView {
  id: string;
  name: string;
  provider: string;
  environment: string;
  connectionMetadata: Record<string, unknown>;
  credentialFingerprint: string;
  status: string;
  lastCheckedAt: string | null;
}

interface MigrationView {
  id: string;
  name: string;
  filename: string;
  status: string;
  error: string | null;
  appliedAt: string | null;
}

function errorMessage(response: Response, json: unknown, fallback: string): string {
  if (json && typeof json === "object" && "error" in json) {
    const error = (json as { error?: { message?: unknown } }).error;
    if (error && typeof error.message === "string") return error.message;
  }
  return `${fallback} (HTTP ${response.status})`;
}

function badgeClass(status: string): string {
  if (status === "passed" || status === "applied" || status === "verified" || status === "active") return "success";
  if (status === "failed" || status === "blocked") return "danger";
  if (status === "not_verified" || status === "pending" || status === "configured") return "warn";
  return "";
}

function SourceTab({ projectId, refreshKey, ...actions }: { projectId: string; refreshKey: number; onAskSelection?: (prompt: string) => void; onWorkspaceChanged?: () => void }) {
  return <EditorSourceExplorer projectId={projectId} refreshKey={refreshKey} {...actions} />;
}

function HistoryTab({ projectId, refreshKey, onWorkspaceChanged }: { projectId: string; refreshKey: number; onWorkspaceChanged?: () => void }) {
  const [checkpoints, setCheckpoints] = useState<CheckpointView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedDiff, setSelectedDiff] = useState<CheckpointDiff | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/checkpoints?limit=25`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not load checkpoints."));
        return;
      }
      setCheckpoints((json.data?.checkpoints ?? []) as CheckpointView[]);
    } catch {
      setError("Network error while loading checkpoints.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function createCheckpoint() {
    setBusy("create");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/checkpoints`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: `manual-${new Date().toISOString().slice(11, 19)}` }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not create checkpoint."));
        return;
      }
      setNotice("Checkpoint saved.");
      await load();
    } catch {
      setError("Network error while saving checkpoint.");
    } finally {
      setBusy(null);
    }
  }

  async function viewDiff(id: string) {
    setBusy(`diff:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/checkpoints/${encodeURIComponent(id)}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not load checkpoint diff."));
        return;
      }
      setSelectedDiff(json.data as CheckpointDiff);
    } catch {
      setError("Network error while loading checkpoint diff.");
    } finally {
      setBusy(null);
    }
  }

  async function rollback(id: string) {
    if (!window.confirm("Rollback the workspace files to this checkpoint? A new checkpoint is created first and no history is deleted.")) return;
    setBusy(`rollback:${id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/checkpoints/${encodeURIComponent(id)}/rollback`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Rollback failed."));
        return;
      }
      const changed = Array.isArray(json.data?.changed) ? json.data.changed.length : 0;
      setNotice(`Rollback completed: ${changed} file${changed === 1 ? "" : "s"} changed.`);
      setSelectedDiff(null);
      await load();
      onWorkspaceChanged?.();
    } catch {
      setError("Network error during rollback.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="faint" style={{ fontSize: 11.5 }}>{checkpoints.length} checkpoint{checkpoints.length === 1 ? "" : "s"}</span>
        <button type="button" className="btn btn-primary btn-sm" style={{ height: 28, padding: "0 10px", fontSize: 11.5 }} onClick={() => void createCheckpoint()} disabled={busy !== null}>
          {busy === "create" ? <Loader2 size={12} className="spin" /> : <History size={12} />} Checkpoint now
        </button>
      </div>
      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {notice && <div className="studio-banner" role="status"><CheckCircle2 size={13} /><span>{notice}</span></div>}
      {loading ? (
        <div className="faint" style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}><Loader2 size={12} className="spin" /> Loading checkpoints…</div>
      ) : checkpoints.length === 0 ? (
        <p className="faint" style={{ fontSize: 12 }}>No checkpoints yet. Checkpoints are created automatically before and after AI edits, and can be created manually here.</p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {checkpoints.map((checkpoint) => (
            <div key={checkpoint.id} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 9 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 12 }}>{checkpoint.label}</strong>
                  {typeof checkpoint.metadata?.beforeId === "string" && !checkpoint.metadata.undoneAt && (
                    <UndoEdit projectId={projectId} checkpointId={checkpoint.id} refresh={() => { void load(); onWorkspaceChanged?.(); }} />
                  )}
                  <div className="faint" style={{ fontSize: 10.5, marginTop: 2 }}>
                    {checkpoint.fileCount} files · {(checkpoint.totalBytes / 1024).toFixed(1)} KB · {checkpoint.contentHash.slice(0, 10)}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 5 }}>
                  <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 10.5 }} onClick={() => void viewDiff(checkpoint.id)} disabled={busy !== null}>
                    {busy === `diff:${checkpoint.id}` ? <Loader2 size={11} className="spin" /> : <FileCode2 size={11} />} Diff
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 10.5 }} onClick={() => void rollback(checkpoint.id)} disabled={busy !== null}>
                    {busy === `rollback:${checkpoint.id}` ? <Loader2 size={11} className="spin" /> : <RotateCcw size={11} />} Rollback
                  </button>
                </div>
              </div>
              {checkpoint.diffSummary.length > 0 && (
                <div className="faint" style={{ fontSize: 10.5, marginTop: 5 }}>
                  {checkpoint.diffSummary.slice(0, 4).map((item) => `${item.status}:${item.path}`).join(" · ")}
                  {checkpoint.diffSummary.length > 4 ? ` +${checkpoint.diffSummary.length - 4} more` : ""}
                </div>
              )}
              {selectedDiff && selectedDiff.checkpoint.id === checkpoint.id && (
                <div style={{ marginTop: 8, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                    <span className="faint" style={{ fontSize: 10.5 }}>Diff vs current ({selectedDiff.files.length} file{selectedDiff.files.length === 1 ? "" : "s"})</span>
                    <button type="button" className="btn btn-ghost btn-sm" style={{ height: 22, padding: "0 7px", fontSize: 10 }} onClick={() => setSelectedDiff(null)}>Close</button>
                  </div>
                  {selectedDiff.files.length === 0 ? (
                    <p className="faint" style={{ fontSize: 11.5 }}>Current workspace matches this checkpoint.</p>
                  ) : (
                    selectedDiff.files.slice(0, 6).map((file) => (
                      <div key={file.path} style={{ marginBottom: 8 }}>
                        <div style={{ fontSize: 11, display: "flex", gap: 6 }}><span className="badge">{file.status}</span><span className="mono">{file.path}</span></div>
                        <pre className="code-view" style={{ maxHeight: 140, overflow: "auto", fontSize: 10.5, marginTop: 4 }}>{file.diff || "(no diff text)"}</pre>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TasksTab({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [requirements, setRequirements] = useState<RequirementView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/requirements`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not load requirement ledger."));
        return;
      }
      setRequirements((json.data?.requirements ?? []) as RequirementView[]);
    } catch {
      setError("Network error while loading requirements.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const grouped = new Map<string, RequirementView[]>();
  for (const requirement of requirements) {
    const list = grouped.get(requirement.runId) ?? [];
    list.push(requirement);
    grouped.set(requirement.runId, list);
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="faint" style={{ fontSize: 11.5 }}>Requirement ledger · {requirements.length} item{requirements.length === 1 ? "" : "s"}</span>
        <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 11 }} onClick={() => void load()}>
          <RefreshCw size={11} /> Refresh
        </button>
      </div>
      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {loading ? (
        <div className="faint" style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}><Loader2 size={12} className="spin" /> Loading requirement ledger…</div>
      ) : requirements.length === 0 ? (
        <p className="faint" style={{ fontSize: 12 }}>No requirements recorded yet. After an AI edit, each extracted requirement is listed with its verified result.</p>
      ) : (
        Array.from(grouped.entries()).slice(0, 8).map(([runId, items]) => (
          <div key={runId} style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 9 }}>
            <div className="faint mono" style={{ fontSize: 10.5, marginBottom: 6 }}>run {runId.slice(0, 12)}…</div>
            <div style={{ display: "grid", gap: 7 }}>
              {items.slice().sort((a, b) => a.requirementIndex - b.requirementIndex).map((item) => (
                <div key={item.id} style={{ display: "grid", gap: 3 }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                    <span className={`badge ${badgeClass(item.verificationStatus)}`} style={{ flex: "0 0 auto" }}>
                      {item.passed ? <CheckCircle2 size={10} /> : <XCircle size={10} />} {item.verificationStatus}
                    </span>
                    <span style={{ fontSize: 12 }}>{item.description}</span>
                  </div>
                  {item.verificationDetail && <span className="faint" style={{ fontSize: 10.5 }}>{item.verificationDetail}</span>}
                  {item.targetFiles.length > 0 && <span className="faint mono" style={{ fontSize: 10 }}>{item.targetFiles.join(", ")}</span>}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function AssetsTab({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [assets, setAssets] = useState<AssetView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/assets`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not load assets."));
        return;
      }
      setAssets((json.data?.assets ?? []) as AssetView[]);
    } catch {
      setError("Network error while loading assets.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("Could not read file."));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
      const mimeType = file.type || "application/octet-stream";
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, mimeType, contentBase64: base64 }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Upload failed."));
        return;
      }
      setNotice(`Uploaded ${file.name}`);
      await load();
    } catch {
      setError("Network error while uploading the asset.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(id)}`, { method: "DELETE" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not delete asset."));
        return;
      }
      await load();
    } catch {
      setError("Network error while deleting the asset.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <label className="btn btn-primary btn-sm" style={{ height: 30, padding: "0 12px", fontSize: 11.5, cursor: "pointer", justifySelf: "start" }}>
        {busy ? <Loader2 size={12} className="spin" /> : <ImagePlus size={12} />} Upload asset
        <input
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/x-icon,font/woff,font/woff2,font/ttf,font/otf"
          style={{ display: "none" }}
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
            event.currentTarget.value = "";
          }}
        />
      </label>
      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {notice && <div className="studio-banner" role="status"><CheckCircle2 size={13} /><span>{notice}</span></div>}
      {loading ? (
        <div className="faint" style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}><Loader2 size={12} className="spin" /> Loading assets…</div>
      ) : assets.length === 0 ? (
        <p className="faint" style={{ fontSize: 12 }}>No uploaded assets yet. Images and fonts are validated, stored per workspace and served read-only.</p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {assets.map((asset) => (
            <div key={asset.id} style={{ display: "flex", gap: 8, alignItems: "center", border: "1px solid var(--border)", borderRadius: 10, padding: 8 }}>
              {asset.mimeType.startsWith("image/") ? (
                <img src={asset.contentUrl} alt={asset.path} style={{ width: 42, height: 42, objectFit: "cover", borderRadius: 6, border: "1px solid var(--border)" }} />
              ) : (
                <Layers size={20} style={{ color: "var(--muted)" }} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="mono" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{asset.path}</div>
                <div className="faint" style={{ fontSize: 10.5 }}>{asset.mimeType} · {(asset.sizeBytes / 1024).toFixed(1)} KB</div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px" }} onClick={() => void remove(asset.id)} disabled={busy} aria-label={`Delete ${asset.path}`}>
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function KnowledgeTab({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [view, setView] = useState<KnowledgeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/knowledge`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not load project knowledge."));
        return;
      }
      setView((json.data?.knowledge ?? null) as KnowledgeView | null);
    } catch {
      setError("Network error while loading project knowledge.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/knowledge`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not index project knowledge."));
        return;
      }
      setView((json.data?.knowledge ?? null) as KnowledgeView | null);
    } catch {
      setError("Network error while indexing project knowledge.");
    } finally {
      setBusy(false);
    }
  }

  const knowledge = view?.knowledge;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="faint" style={{ fontSize: 11.5 }}>{view ? `v${view.version} · ${view.stale ? "stale" : "fresh"}` : "not indexed"}</span>
        <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 8px", fontSize: 11 }} onClick={() => void refresh()} disabled={busy}>
          {busy ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />} Re-index
        </button>
      </div>
      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {loading ? (
        <div className="faint" style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}><Loader2 size={12} className="spin" /> Loading knowledge…</div>
      ) : !knowledge ? (
        <p className="faint" style={{ fontSize: 12 }}>No project knowledge indexed yet. Click Re-index to run AST, dependency, route and schema analysis.</p>
      ) : (
        <div style={{ display: "grid", gap: 8, fontSize: 11.5 }}>
          <div className="kv" style={{ display: "grid", gridTemplateColumns: "110px 1fr", gap: "4px 8px" }}>
            <span className="faint">Project type</span><span>{knowledge.repository.projectType}</span>
            <span className="faint">Files / bytes</span><span>{knowledge.repository.fileCount} / {knowledge.repository.totalBytes}</span>
            <span className="faint">Frontend</span><span>{knowledge.frameworks.frontend ?? "none detected"}</span>
            <span className="faint">Backend</span><span>{knowledge.frameworks.backend ?? "none detected"}</span>
            <span className="faint">Frameworks</span><span>{knowledge.frameworks.detected.slice(0, 10).join(", ") || "none"}</span>
            <span className="faint">Routes</span><span>{knowledge.routes.slice(0, 8).map((route) => route.path).join(", ") || "none"}</span>
            <span className="faint">Components</span><span>{knowledge.components.slice(0, 8).join(", ") || "none"}</span>
            <span className="faint">DB models</span><span>{knowledge.database.models.slice(0, 10).join(", ") || "none"}</span>
            <span className="faint">Migrations</span><span>{knowledge.database.migrations.slice(0, 6).join(", ") || "none"}</span>
            <span className="faint">Env vars</span><span>{knowledge.database.envRequirements.slice(0, 10).join(", ") || "none"}</span>
            <span className="faint">Tests</span><span>{knowledge.tests.files.slice(0, 6).join(", ") || "none"}</span>
            <span className="faint">Auth files</span><span>{knowledge.auth.files.slice(0, 6).join(", ") || "none"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function DatabaseTab({ projectId, refreshKey }: { projectId: string; refreshKey: number }) {
  const [connections, setConnections] = useState<ConnectionView[]>([]);
  const [migrations, setMigrations] = useState<MigrationView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [provider, setProvider] = useState("postgresql");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [credentials, setCredentials] = useState("");
  const [migrationName, setMigrationName] = useState("");
  const [migrationSql, setMigrationSql] = useState("");
  const [querySql, setQuerySql] = useState("select name from sqlite_master where type = 'table'");
  const [queryResult, setQueryResult] = useState<{ columns: string[]; rows: Array<Record<string, unknown>>; rowCount: number; truncated: boolean } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [connectionsResponse, migrationsResponse] = await Promise.all([
        fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/connections`, { cache: "no-store" }),
        fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/migrations`, { cache: "no-store" }),
      ]);
      const connectionsJson = await connectionsResponse.json().catch(() => ({}));
      const migrationsJson = await migrationsResponse.json().catch(() => ({}));
      if (!connectionsResponse.ok) setError(errorMessage(connectionsResponse, connectionsJson, "Could not load database connections."));
      else setConnections((connectionsJson.data?.connections ?? []) as ConnectionView[]);
      if (migrationsResponse.ok) setMigrations((migrationsJson.data?.migrations ?? []) as MigrationView[]);
    } catch {
      setError("Network error while loading database state.");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function createConnection(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connection");
    setError(null);
    setNotice(null);
    try {
      const metadata: Record<string, unknown> = {};
      if (host.trim()) metadata.host = host.trim();
      if (port.trim()) metadata.port = Number(port);
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/connections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, provider, credentials, connectionMetadata: metadata }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not save database connection."));
        return;
      }
      setNotice("Connection saved with encrypted credentials.");
      setCredentials("");
      setName("");
      setHost("");
      setPort("");
      await load();
    } catch {
      setError("Network error while saving the database connection.");
    } finally {
      setBusy(null);
    }
  }

  async function verifyConnection(id: string) {
    setBusy(`verify:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/connections/${encodeURIComponent(id)}`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Verification failed."));
        return;
      }
      setNotice(json.data?.detail ?? (json.data?.verified ? "Connection verified." : "Connection not verified."));
      await load();
    } catch {
      setError("Network error while verifying connection.");
    } finally {
      setBusy(null);
    }
  }

  async function revokeConnection(id: string) {
    setBusy(`revoke:${id}`);
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/connections/${encodeURIComponent(id)}`, { method: "DELETE" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Could not revoke connection."));
        return;
      }
      await load();
    } catch {
      setError("Network error while revoking connection.");
    } finally {
      setBusy(null);
    }
  }

  async function runMigration(event: React.FormEvent) {
    event.preventDefault();
    setBusy("migration");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/migrations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: migrationName, sql: migrationSql }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Migration failed."));
        if (json?.data?.migration) setMigrations((prev) => [json.data.migration as MigrationView, ...prev]);
        return;
      }
      setNotice(`Migration applied (${json.data?.statements ?? 1} statement(s)) in the isolated workspace database.`);
      setMigrationName("");
      setMigrationSql("");
      await load();
    } catch {
      setError("Network error while running migration.");
    } finally {
      setBusy(null);
    }
  }

  async function runQuery(event: React.FormEvent) {
    event.preventDefault();
    setBusy("query");
    setError(null);
    try {
      const response = await fetch(`/api/editor/projects/${encodeURIComponent(projectId)}/database/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: querySql }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(errorMessage(response, json, "Query failed."));
        return;
      }
      setQueryResult(json.data as { columns: string[]; rows: Array<Record<string, unknown>>; rowCount: number; truncated: boolean });
    } catch {
      setError("Network error while running query.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 12, fontSize: 11.5 }}>
      {error && <div className="studio-banner error" role="alert"><AlertTriangle size={13} /><span>{error}</span></div>}
      {notice && <div className="studio-banner" role="status"><CheckCircle2 size={13} /><span>{notice}</span></div>}
      {loading && <div className="faint" style={{ display: "flex", gap: 6, alignItems: "center" }}><Loader2 size={12} className="spin" /> Loading database configuration…</div>}

      <div>
        <strong style={{ fontSize: 12 }}><Database size={12} style={{ verticalAlign: "-2px" }} /> External connections</strong>
        <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
          {connections.length === 0 ? <span className="faint">No external connections configured.</span> : connections.map((connection) => (
            <div key={connection.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 7, display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
              <div style={{ minWidth: 0 }}>
                <div><strong>{connection.name}</strong> <span className={`badge ${badgeClass(connection.status)}`}>{connection.status}</span></div>
                <div className="faint mono" style={{ fontSize: 10 }}>{connection.provider} · {connection.environment} · key {connection.credentialFingerprint.slice(0, 8)}…</div>
              </div>
              <div style={{ display: "flex", gap: 4 }}>
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: "0 7px", fontSize: 10 }} onClick={() => void verifyConnection(connection.id)} disabled={busy !== null}>
                  {busy === `verify:${connection.id}` ? <Loader2 size={10} className="spin" /> : "Verify"}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: "0 7px", fontSize: 10 }} onClick={() => void revokeConnection(connection.id)} disabled={busy !== null} aria-label={`Revoke ${connection.name}`}>
                  <Trash2 size={10} />
                </button>
              </div>
            </div>
          ))}
        </div>
        <form onSubmit={(event) => void createConnection(event)} style={{ display: "grid", gap: 5, marginTop: 8 }}>
          <input className="input" style={{ height: 28, fontSize: 11 }} placeholder="Connection name" value={name} onChange={(event) => setName(event.target.value)} required />
          <div style={{ display: "flex", gap: 5 }}>
            <select
              className="select"
              style={{ height: 32, padding: "0 28px 0 10px", fontSize: 12, lineHeight: "30px", flex: 1, minWidth: 120 }}
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
              aria-label="Database provider"
            >
              <option value="postgresql">PostgreSQL</option>
              <option value="supabase">Supabase</option>
              <option value="mysql">MySQL</option>
              <option value="mongodb">MongoDB</option>
              <option value="sqlite">Workspace SQLite</option>
            </select>
            <input className="input" style={{ height: 28, fontSize: 11, width: 76 }} placeholder="Host" value={host} onChange={(event) => setHost(event.target.value)} />
            <input className="input" style={{ height: 28, fontSize: 11, width: 54 }} placeholder="Port" value={port} onChange={(event) => setPort(event.target.value)} inputMode="numeric" />
          </div>
          <input className="input" style={{ height: 28, fontSize: 11 }} type="password" placeholder="Credentials (encrypted at rest)" value={credentials} onChange={(event) => setCredentials(event.target.value)} required autoComplete="off" />
          <button type="submit" className="btn btn-ghost btn-sm" style={{ height: 26, fontSize: 10.5, justifySelf: "start" }} disabled={busy !== null}>Save encrypted connection</button>
        </form>
      </div>

      <div>
        <strong style={{ fontSize: 12 }}><Layers size={12} style={{ verticalAlign: "-2px" }} /> Isolated workspace migrations</strong>
        <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
          {migrations.slice(0, 6).map((migration) => (
            <div key={migration.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className={`badge ${badgeClass(migration.status)}`}>{migration.status}</span>
              <span className="mono" style={{ fontSize: 10 }}>{migration.filename}</span>
            </div>
          ))}
          {migrations.length === 0 && <span className="faint">No migrations applied yet.</span>}
        </div>
        <form onSubmit={(event) => void runMigration(event)} style={{ display: "grid", gap: 5, marginTop: 7 }}>
          <input className="input" style={{ height: 28, fontSize: 11 }} placeholder="Migration name" value={migrationName} onChange={(event) => setMigrationName(event.target.value)} required />
          <textarea className="input" style={{ fontSize: 11, fontFamily: "monospace" }} rows={3} placeholder="create table todos (id integer primary key, title text not null)" value={migrationSql} onChange={(event) => setMigrationSql(event.target.value)} required />
          <button type="submit" className="btn btn-primary btn-sm" style={{ height: 26, fontSize: 10.5, justifySelf: "start" }} disabled={busy !== null}>
            {busy === "migration" ? <Loader2 size={11} className="spin" /> : null} Apply migration
          </button>
        </form>
      </div>

      <div>
        <strong style={{ fontSize: 12 }}>Read-only query</strong>
        <form onSubmit={(event) => void runQuery(event)} style={{ display: "grid", gap: 5, marginTop: 6 }}>
          <textarea className="input" style={{ fontSize: 11, fontFamily: "monospace" }} rows={2} value={querySql} onChange={(event) => setQuerySql(event.target.value)} aria-label="Read-only SQL query" />
          <button type="submit" className="btn btn-ghost btn-sm" style={{ height: 26, fontSize: 10.5, justifySelf: "start" }} disabled={busy !== null}>
            {busy === "query" ? <Loader2 size={11} className="spin" /> : null} Run SELECT
          </button>
        </form>
        {queryResult && (
          <div style={{ marginTop: 6 }}>
            <div className="faint" style={{ fontSize: 10.5, marginBottom: 4 }}>{queryResult.rowCount} row{queryResult.rowCount === 1 ? "" : "s"}{queryResult.truncated ? " (truncated)" : ""}</div>
            <pre className="code-view" style={{ maxHeight: 140, overflow: "auto", fontSize: 10.5 }}>{JSON.stringify(queryResult.rows, null, 2)}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

export function StudioRightPane({
  tab,
  projectId,
  refreshKey,
  onAskSelection,
  onWorkspaceChanged,
}: {
  tab: Exclude<StudioRightTab, "files">;
  projectId: string;
  refreshKey: number;
  onAskSelection?: (prompt: string) => void;
  onWorkspaceChanged?: () => void;
}) {
  if (tab === "source") return <SourceTab projectId={projectId} refreshKey={refreshKey} {...(onWorkspaceChanged ? { onWorkspaceChanged } : {})} {...(onAskSelection ? { onAskSelection } : {})} />;
  if (tab === "harness") return <StudioHarnessPanel projectId={projectId} {...(onWorkspaceChanged ? { onWorkspaceChanged } : {})} />;
  if (tab === "history") return <HistoryTab projectId={projectId} refreshKey={refreshKey} {...(onWorkspaceChanged ? { onWorkspaceChanged } : {})} />;
  if (tab === "tasks") return <TasksTab projectId={projectId} refreshKey={refreshKey} />;
  if (tab === "assets") return <AssetsTab projectId={projectId} refreshKey={refreshKey} />;
  if (tab === "knowledge") return <KnowledgeTab projectId={projectId} refreshKey={refreshKey} />;
  return <DatabaseTab projectId={projectId} refreshKey={refreshKey} />;
}
