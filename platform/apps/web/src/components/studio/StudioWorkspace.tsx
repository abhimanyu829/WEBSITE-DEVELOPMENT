"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  History,
  Info,
  Link2,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  Rocket,
  RotateCw,
  Send,
  Smartphone,
  Sparkles,
  Tablet,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { formatRelativeTime } from "@getlayers/ui";
import type { ChangedFileLike, EntitlementRow } from "@getlayers/shared";
import { CopyButton } from "@/components/CopyButton";
import { LogoMark } from "@/components/Logo";
import { StudioRightPane, type StudioRightTab } from "@/components/studio/StudioRightPane";
import { ComposerReview } from "./ComposerReview";
import { SmartComposerPanel } from "./SmartComposerPanel";
import { ImageAnalyzerPanel } from "./ImageAnalyzerPanel";
import { UndoEdit } from "./UndoEdit";

interface StudioFile {
  path: string;
  content?: string;
  bytes?: number;
  version: number;
  updated_at: string;
}

interface StudioMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  created_at: string;
  run_id: string | null;
  model_config_id: string | null;
  tool_calls: Record<string, unknown>[] | null;
  pending?: boolean;
}

interface StudioModel {
  id: string;
  displayName: string;
  provider: string;
  modelId: string;
  description: string;
  maxTokens: number;
  rateLimitPerMinute: number;
  isDefault: boolean;
}

interface StudioDeployment {
  id: string;
  status: string;
  provider: string;
  url: string | null;
  logs: string | null;
  created_at: string;
  finished_at: string | null;
}

interface StudioProject {
  id: string;
  name: string;
  slug: string;
  status: string;
  deployed_url: string | null;
  current_deployment_id: string | null;
  template_id: string | null;
  updated_at: string;
}

interface EditorPayload {
  project: StudioProject;
  files: StudioFile[];
  messages: StudioMessage[];
  sessionId: string;
  deployments: StudioDeployment[];
  models: StudioModel[];
  entitlements: EntitlementRow[];
  flags: Record<string, boolean>;
  org: { id: string; plan: string };
  appUrl: string;
  previewUrl?: string | null;
  workspace?: {
    sandbox: "ready" | "recovering" | "failed";
    preview: "ready" | "recovering" | "failed";
    bindingId?: string | null;
    errorCode?: string | null;
    retryable?: boolean;
  } | null;
}

interface EditStreamResult {
  changed?: ChangedFileLike[];
  files?: StudioFile[];
  project?: StudioProject;
  run?: { token_input?: number; token_output?: number; cost_estimate?: number };
  model?: { display_name?: string };
  userMessage?: StudioMessage;
  assistantMessage?: StudioMessage;
  idempotent?: boolean;
  agent?: {
    recovered?: boolean;
    stages?: Array<{ stage: string; status: string; detail?: string }>;
    verification?: Record<string, unknown>;
    status?: string;
    mode?: string;
    modeLabel?: string;
    modeConfidence?: number | null;
    editsRemaining?: number | null;
    quotaCharged?: boolean;
    readOnly?: boolean;
  } | null;
}

interface EditStreamError {
  code?: string;
  message?: string;
  status?: number;
}

function friendlyEditError(message: string): string {
  if (/sandbox service returned 404|sandbox.*404|404.*sandbox/i.test(message)) return "Workspace was restarted. Your edit was not applied. Retry.";
  if (/sandbox|workspace.*unavailable/i.test(message) && !/restarted/i.test(message)) return "Workspace temporarily unavailable — retry.";
  return message || "The edit could not be completed.";
}

function agentMeta(message: StudioMessage): {
  stages?: Array<{ stage: string; status: string; detail?: string; at?: string }>;
  verification?: Record<string, unknown>;
  recovered?: boolean;
  friendly?: boolean;
  mode?: string;
  modeLabel?: string;
  modeConfidence?: number | null;
} | null {
  if (!message.tool_calls?.length) return null;
  for (const call of message.tool_calls) {
    if (call && typeof call === "object" && (Array.isArray(call.stages) || call.verification || call.friendly || call.recovered || typeof call.mode === "string")) {
      return call as {
        stages?: Array<{ stage: string; status: string; detail?: string; at?: string }>;
        verification?: Record<string, unknown>;
        recovered?: boolean;
        friendly?: boolean;
        mode?: string;
        modeLabel?: string;
        modeConfidence?: number | null;
      };
    }
  }
  return null;
}

function verificationFlags(verification: Record<string, unknown> | undefined): { build: boolean | null; preview: boolean | null; tests: boolean | null } {
  if (!verification) return { build: null, preview: null, tests: null };
  const boolOr = (value: unknown): boolean | null => (typeof value === "boolean" ? value : value === "pass" ? true : value === "fail" ? false : null);
  if (
    typeof verification.buildOk === "boolean" ||
    typeof verification.visionPassed === "boolean" ||
    typeof verification.previewOk === "boolean" ||
    typeof verification.testsOk === "boolean"
  ) {
    const checks = Array.isArray(verification.smokeTests) ? (verification.smokeTests as Array<{ passed?: boolean }>) : [];
    return {
      build: typeof verification.buildOk === "boolean" ? verification.buildOk : null,
      preview:
        typeof verification.visionPassed === "boolean"
          ? verification.visionPassed
          : typeof verification.previewOk === "boolean"
            ? verification.previewOk
            : null,
      tests:
        checks.length > 0 && typeof verification.testsOk !== "boolean"
          ? checks.every((c) => c.passed === true)
          : boolOr(verification.testsOk ?? verification.tests),
    };
  }
  return { build: boolOr(verification.build), preview: boolOr(verification.preview), tests: boolOr(verification.tests) };
}

function stageLabel(stage: string): string {
  switch (stage) {
    case "routing":
      return "Mode routing";
    case "context":
    case "reading":
      return "Reading source";
    case "planning":
      return "Planning";
    case "editing":
      return "Editing";
    case "building":
      return "Building";
    case "verifying":
      return "Verifying";
    case "retrying":
      return "Retrying";
    case "commit":
      return "Committing";
    case "completed":
      return "Done";
    default:
      return stage;
  }
}

interface FileVersion {
  id: string;
  path: string;
  version: number;
  content?: string;
  bytes?: number;
  created_by_ai: boolean;
  created_at: string;
}

type Device = "desktop" | "tablet" | "mobile";
type MobileTab = "chat" | "preview" | "code";
type Banner = { tone: "info" | "success" | "error" | "warn"; text: string } | null;
type StudioMode = "auto" | "chat" | "explain" | "review" | "build" | "debug" | "test" | "terminal";
const STUDIO_MODES: Array<[StudioMode, string]> = [
  ["auto", "Auto mode"],
  ["chat", "Chat"],
  ["explain", "Explain"],
  ["review", "Review"],
  ["build", "Build"],
  ["debug", "Debug"],
  ["test", "Test"],
  ["terminal", "Terminal"],
];

function newKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `edit-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function messageChanges(message: StudioMessage): { path: string; summary: string }[] {
  if (!message.tool_calls?.length) return [];
  const out: { path: string; summary: string }[] = [];
  for (const call of message.tool_calls) {
    const summary = call.summary;
    if (Array.isArray(summary)) {
      for (const item of summary) {
        if (item && typeof item === "object" && "path" in item) {
          out.push({ path: String((item as { path: unknown }).path), summary: String((item as { summary?: unknown }).summary ?? "Updated") });
        }
      }
    }
  }
  return out;
}

export function StudioWorkspace({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [chatPaneWidth, setChatPaneWidth] = useState(340);
  const [codePaneWidth, setCodePaneWidth] = useState(300);
  const [resizingPane, setResizingPane] = useState<"chat" | "code" | null>(null);
  const [maximizedPane, setMaximizedPane] = useState<"chat" | "preview" | "code" | null>(null);
  const [composerOpen, setComposerOpen] = useState(true);
  const gridRef = useRef<HTMLDivElement | null>(null);

  const startPaneResize = (pane: "chat" | "code") => (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setResizingPane(pane);
    const startX = event.clientX;
    const startChat = chatPaneWidth;
    const startCode = codePaneWidth;
    const handleMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const total = gridRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      if (pane === "chat") {
        const maxChat = Math.max(260, Math.min(580, total - startCode - 300));
        setChatPaneWidth(Math.max(260, Math.min(maxChat, Math.round(startChat + dx))));
      } else {
        const maxCode = Math.max(240, Math.min(540, total - startChat - 300));
        setCodePaneWidth(Math.max(240, Math.min(maxCode, Math.round(startCode - dx))));
      }
    };
    const handleUp = () => {
      setResizingPane(null);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  };
  const [payload, setPayload] = useState<EditorPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [files, setFiles] = useState<StudioFile[]>([]);
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [deployments, setDeployments] = useState<StudioDeployment[]>([]);
  const [project, setProject] = useState<StudioProject | null>(null);
  const [models, setModels] = useState<StudioModel[]>([]);
  const [entitlements, setEntitlements] = useState<EntitlementRow[]>([]);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [banner, setBanner] = useState<Banner>(null);
  const [activeFile, setActiveFile] = useState("index.html");
  const [rightTab, setRightTab] = useState<StudioRightTab>("source");
  const [sourceRefreshKey, setSourceRefreshKey] = useState(0);
  const [activeEditKey, setActiveEditKey] = useState<string | null>(null);
  const [changedPaths, setChangedPaths] = useState<string[]>([]);
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [device, setDevice] = useState<Device>("desktop");
  const [previewKey, setPreviewKey] = useState(0);
  const previewFrame = useRef<HTMLIFrameElement>(null);
  const [inspect, setInspect] = useState(false);
  const [element, setElement] = useState<{tag: string; text: string; source_ref?: string} | null>(null);
  useEffect(() => {
    if (!inspect) return;
    function pick(e: MessageEvent) {
      if (!previewFrame.current || e.source !== previewFrame.current.contentWindow || e.origin !== "null") return;
      const d = e.data;
      if (d?.type === "studio.pick" && typeof d.tag === "string" && /^(button|a|h[123]|p|span)$/.test(d.tag) && typeof d.text === "string" && d.text.trim() && d.text.length <= 200) {
        setElement({ tag: d.tag, text: d.text, ...(typeof d.source_ref === "string" && d.source_ref.length <= 420 ? { source_ref: d.source_ref } : {}) });
      }
    }
    window.addEventListener("message", pick);
    return () => window.removeEventListener("message", pick);
  }, [inspect]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<MobileTab>("preview");
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishProvider, setPublishProvider] = useState<"local" | "vercel">("local");
  const [publishing, setPublishing] = useState(false);
  const [deployResult, setDeployResult] = useState<StudioDeployment | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [rollbackBusy, setRollbackBusy] = useState<string | null>(null);
  const [openingPreview, setOpeningPreview] = useState(false);
  const [feedback, setFeedback] = useState<Record<string, "good" | "bad">>({});
  const [feedbackBusy, setFeedbackBusy] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<{ tokensIn: number; tokensOut: number; cost: number; model: string } | null>(null);
  const [workspaceHealth, setWorkspaceHealth] = useState<EditorPayload["workspace"]>(null);
  const [retryingWorkspace, setRetryingWorkspace] = useState(false);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [liveStage, setLiveStage] = useState<string | null>(null);
  const [liveRequirementText, setLiveRequirementText] = useState<string | null>(null);
  const [mode, setMode] = useState<StudioMode>("auto");
  const [liveMode, setLiveMode] = useState<string | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const retryWorkspace = useCallback(async () => {
    setRetryingWorkspace(true);
    try {
      await loadProject();
    } finally {
      setRetryingWorkspace(false);
    }
  }, []);

  const applyPayload = useCallback((data: EditorPayload) => {
    setPayload(data);
    setFiles(data.files);
    if (typeof data.previewUrl === "string" && data.previewUrl.length > 0) {
      setPreviewUrl(data.previewUrl);
    }
    setMessages(data.messages);
    setDeployments(data.deployments);
    setProject(data.project);
    setModels(data.models);
    setEntitlements(data.entitlements);
    setWorkspaceHealth(data.workspace ?? null);
    setSelectedModelId((current) => {
      if (current && data.models.some((m) => m.id === current)) return current;
      return (data.models.find((m) => m.isDefault) ?? data.models[0])?.id ?? "";
    });
    setActiveFile((current) => (data.files.some((f) => f.path === current) ? current : data.files[0]?.path ?? "index.html"));
  }, []);

  const loadProject = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.push(`/sign-in?redirect_url=${encodeURIComponent(`/studio/${projectId}`)}`);
        return;
      }
      if (!response.ok) {
        setLoadError(json?.error?.message ?? "Could not load this project.");
        setLoading(false);
        return;
      }
      applyPayload(json.data as EditorPayload);
      setLoading(false);
    } catch {
      setLoadError("Network error while loading the project.");
      setLoading(false);
    }
  }, [applyPayload, projectId, router]);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  // Persist the user's Studio mode per project without altering the existing layout.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(`studio.mode.${projectId}`) as StudioMode | null;
      if (saved && STUDIO_MODES.some(([value]) => value === saved)) setMode(saved);
    } catch {
      // localStorage can be unavailable in hardened browser contexts.
    }
  }, [projectId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(`studio.mode.${projectId}`, mode);
    } catch {
      // Persistence is best-effort; the selected mode still applies for this session.
    }
  }, [mode, projectId]);

  // Load a signed opaque-origin preview without exposing raw source in API payloads.
  useEffect(() => {
    if (!payload || previewUrl) return;
    let cancelled = false;
    fetch(`/api/projects/${projectId}/preview-url`, { method: "POST" })
      .then((response) => response.json().catch(() => ({})))
      .then((json) => {
        if (cancelled) return;
        const url = json?.data?.url ?? json?.data?.signedPreview?.url ?? null;
        if (typeof url === "string" && url.length > 0) setPreviewUrl(url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [payload, previewUrl, projectId]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  useEffect(() => {
    if (!banner || banner.tone === "error") return;
    const timer = window.setTimeout(() => setBanner(null), 6000);
    return () => window.clearTimeout(timer);
  }, [banner]);

  // Load version history for the selected file.
  useEffect(() => {
    if (!payload) return;
    let cancelled = false;
    setVersionsLoading(true);
    fetch(`/api/projects/${projectId}/files/restore?path=${encodeURIComponent(activeFile)}`, { cache: "no-store" })
      .then((response) => response.json())
      .then((json) => {
        if (cancelled) return;
        setVersions((json?.data?.versions ?? []) as FileVersion[]);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeFile, payload, projectId, files]);

  const activeFileData = files.find((file) => file.path === activeFile) ?? files[0];
  const fallbackPreviewHtml =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Preview</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080808;color:#eee;font-family:system-ui,sans-serif}p{color:#999}</style></head><body><main style="text-align:center"><h1>Preparing preview</h1><p>Rendering the verified project in an isolated preview frame.</p></main></body></html>';

  const aiEditEntitlement = entitlements.find((item) => item.feature === "ai_edits");
  const selectedModel = models.find((model) => model.id === selectedModelId) ?? models[0];
  const remainingEdits = aiEditEntitlement ? Math.max(0, aiEditEntitlement.limit_value - aiEditEntitlement.used_value) : null;

  const suggestions = useMemo(() => {
    const list = ["Make the accent emerald green", "Change the background to a warm off-white", "Use a serif font", "Change the headline to Built for what's next."];
    return list.slice(0, 5);
  }, []);

  async function refreshPreview() {
    setPreviewKey((key) => key + 1);
    try {
      const response = await fetch(`/api/editor/projects/${projectId}/preview/refresh`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: friendlyEditError(json?.error?.message ?? "Could not refresh the preview link.") });
        return;
      }
      const nextPreviewUrl = json?.data?.signedPreview?.url ?? json?.data?.previewUrl;
      if (typeof nextPreviewUrl === "string" && nextPreviewUrl.length > 0) setPreviewUrl(nextPreviewUrl);
      setPreviewKey((key) => key + 1);
    } catch {
      setBanner({ tone: "error", text: "Network error while refreshing the preview link." });
    }
  }

  async function cancelActiveEdit() {
    if (!activeEditKey) return;
    try {
      await fetch(`/api/studio/chat/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, taskId: activeEditKey }),
      }).catch(() => undefined);
      const response = await fetch(`/api/editor/projects/${projectId}/runs/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotencyKey: activeEditKey, reason: "Cancelled from Studio" }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: json?.error?.message ?? "Could not request cancellation." });
        return;
      }
      setBanner({ tone: "info", text: "Cancellation requested. Waiting for the current step to stop safely..." });
    } catch {
      setBanner({ tone: "error", text: "Network error while requesting cancellation." });
    }
  }

  async function sendPrompt(override?: string) {
    const prompt = (override ?? input).trim();
    if (prompt.length < 2 || sending) return;
    if (!payload) return;
    if (workspaceHealth?.sandbox === "failed") {
      setBanner({ tone: "warn", text: "Workspace temporarily unavailable - retry." });
      return;
    }
    const editKey = newKey();
    setSending(true);
    setBanner(null);
    setLastFailedPrompt(null);
    setActiveEditKey(editKey);
    setLiveStage("Queued");
    setLiveMode(null);
    setLiveRequirementText(null);
    const tempId = `temp-user-${Date.now()}`;
    const tempAssistantId = `temp-assistant-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: tempId, role: "user", content: prompt, created_at: new Date().toISOString(), run_id: null, model_config_id: selectedModelId || null, tool_calls: null, pending: true },
      { id: tempAssistantId, role: "assistant", content: "Starting the edit run...", created_at: new Date().toISOString(), run_id: null, model_config_id: selectedModelId || null, tool_calls: null, pending: true },
    ]);
    if (!override) setInput("");
    try {
      const openStream = (cursor?: string) => fetch(`/api/studio/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cursor ? { "Last-Event-ID": cursor } : {}) },
        body: JSON.stringify({
          projectId,
          prompt,
          mode,
          ...(mode !== "auto" ? { lockedMode: mode } : {}),
          ...(selectedModelId ? { modelConfigId: selectedModelId } : {}),
          idempotencyKey: editKey,
          structuredEvents: true,
        }),
      });
      const response = await openStream();
      if (response.status === 401) {
        router.push(`/sign-in?redirect_url=${encodeURIComponent(`/studio/${projectId}`)}`);
        return;
      }
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        const rawMessage: string = json?.error?.message ?? "The edit could not be completed.";
        const message = friendlyEditError(rawMessage);
        setBanner({ tone: "error", text: message });
        setLastFailedPrompt(prompt);
        if (json?.error?.code === "SANDBOX_UNAVAILABLE") setWorkspaceHealth((prev) => ({ ...(prev ?? { preview: "recovering" }), sandbox: "failed", preview: "failed", retryable: true }));
        await loadProject();
        return;
      }
      let reader = response.body?.getReader();
      let cursor = "", reconnects = 0, ended = false;
      if (!reader) throw new Error("Streaming response body is unavailable.");
      const decoder = new TextDecoder();
      let buffer = "";
      const results: EditStreamResult[] = [];
      const errors: EditStreamError[] = [];
      let streamedText = "";
      const handleEvent = (rawEvent: string) => {
        const lines = rawEvent.split(/\r?\n/);
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of lines) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(dataLines.join("\n"));
        } catch {
          return;
        }
        if (eventName.startsWith("task.") && parsed && typeof parsed === "object") {
          const envelope = parsed as { id?: string; source?: string; type?: string; data?: unknown };
          if (envelope.type !== eventName || typeof envelope.source !== "string") return;
          cursor = envelope.id ?? "";
          ended = envelope.source === "done";
          eventName = envelope.source;
          parsed = envelope.data;
        }
        if (eventName === "status" && parsed && typeof parsed === "object") {
          const status = parsed as { label?: unknown; stages?: unknown; requirements?: unknown };
          if (typeof status.label === "string") setLiveStage(status.label);
          if (Array.isArray(status.stages)) {
            const stages = status.stages as Array<{ stage?: unknown; status?: unknown; detail?: unknown }>;
            const active = [...stages].reverse().find((stage) => stage && stage.status === "running") ?? stages[stages.length - 1];
            if (active && typeof active.stage === "string") {
              const detail = typeof active.detail === "string" && active.detail ? ` - ${active.detail.slice(0, 120)}` : "";
              setLiveStage(`${active.stage.charAt(0).toUpperCase()}${active.stage.slice(1)}${detail}`);
            }
          }
          if (status.requirements && typeof status.requirements === "object") {
            const req = status.requirements as { total?: unknown; passed?: unknown; failed?: unknown; notVerified?: unknown; pending?: unknown };
            const total = Number(req.total ?? 0);
            if (Number.isFinite(total) && total > 0) {
              setLiveRequirementText(`Requirements: ${Number(req.passed ?? 0)}/${total} verified${Number(req.failed ?? 0) ? `, ${Number(req.failed)} failed` : ""}${Number(req.notVerified ?? 0) ? `, ${Number(req.notVerified)} not verified` : ""}`);
            }
          }
          if (!streamedText) setMessages((prev) => prev.map((message) => message.id === tempAssistantId ? { ...message, content: typeof status.label === "string" ? `Working: ${status.label}...` : message.content } : message));
        } else if (eventName === "mode_classified" && parsed && typeof parsed === "object") {
          const info = parsed as { mode?: unknown; confidence?: unknown; clarification_needed?: unknown };
          if (typeof info.mode === "string") {
            setLiveMode(info.mode);
            setLiveStage(`${info.mode.charAt(0).toUpperCase()}${info.mode.slice(1)} mode selected`);
          }
          if (info.clarification_needed === true) setLiveRequirementText("Clarification requested before editing.");
        } else if (eventName === "stage_progress" && parsed && typeof parsed === "object") {
          const stage = parsed as { stage?: unknown; status?: unknown; detail?: unknown };
          if (typeof stage.stage === "string") {
            const label = stageLabel(stage.stage);
            const detail = typeof stage.detail === "string" && stage.detail ? ` - ${stage.detail.slice(0, 120)}` : "";
            setLiveStage(`${label}${stage.status === "completed" ? " complete" : stage.status === "failed" ? " failed" : "..."}${detail}`);
            if (!streamedText) setMessages((prev) => prev.map((message) => message.id === tempAssistantId ? { ...message, content: `Working: ${label}${detail}...` } : message));
          }
        } else if (eventName === "tool_call" && parsed && typeof parsed === "object") {
          const call = parsed as { tool?: unknown; success?: unknown; error_code?: unknown };
          if (typeof call.tool === "string") setLiveStage(`Tool ${call.tool}${call.success === false ? " failed" : " complete"}`);
        } else if (eventName === "token" && parsed && typeof parsed === "object") {
          const piece = (parsed as { text?: unknown }).text;
          if (typeof piece === "string" && piece.length > 0) {
            streamedText += piece;
            setMessages((prev) => prev.map((message) => message.id === tempAssistantId ? { ...message, content: streamedText } : message));
          }
        } else if (eventName === "verification_start") {
          setLiveStage("Verifying build, tests, DOM, pixel, click and console checks...");
        } else if (eventName === "verification_result" && parsed && typeof parsed === "object") {
          const check = parsed as { ok?: unknown; failed_reasons?: unknown };
          if (check.ok === true) {
            setLiveStage("Verification passed");
            setLiveRequirementText("Verification passed");
          } else {
            const reasons = Array.isArray(check.failed_reasons) ? (check.failed_reasons as unknown[]).slice(0, 2).join("; ") : "";
            setLiveRequirementText(`Verification failed${reasons ? `: ${reasons}` : ""}`);
            setLiveStage("Verification failed - repairing...");
          }
        } else if (eventName === "security_event" && parsed && typeof parsed === "object") {
          setLiveRequirementText("Safety scan ignored suspicious repository instructions.");
          setBanner({ tone: "warn", text: "Repository content contained unsafe instructions that were ignored." });
        } else if (eventName === "committed") {
          setLiveStage("Committing verified changes...");
          setSourceRefreshKey((key) => key + 1);
          setPreviewKey((key) => key + 1);
        } else if (eventName === "result" && parsed && typeof parsed === "object") {
          results.push(parsed as EditStreamResult);
        } else if (eventName === "error" && parsed && typeof parsed === "object") {
          errors.push(parsed as EditStreamError);
        }
      };
      while (true) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done && cursor && !ended && reconnects++ < 2) {
          const resumed = await openStream(cursor);
          if (!resumed.ok || !resumed.body) throw new Error("Stream interrupted. Reload to confirm edit status.");
          reader = resumed.body.getReader(); buffer = ""; decoder.decode();
          continue;
        }
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          handleEvent(rawEvent);
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (buffer.trim()) handleEvent(buffer);
      const data = results[0];
      const streamError = errors[0];
      if (!data) {
        const message = friendlyEditError(streamError?.message ?? "The edit could not be completed.");
        setBanner({ tone: "error", text: message });
        setLastFailedPrompt(prompt);
        if (streamError?.code === "SANDBOX_UNAVAILABLE") setWorkspaceHealth((prev) => ({ ...(prev ?? { preview: "recovering" }), sandbox: "failed", preview: "failed", retryable: true }));
        if (streamError?.code === "STUDIO_CANCELLED") setBanner({ tone: "info", text: "Run cancelled before any changes were committed." });
        await loadProject();
        return;
      }
      const changed: ChangedFileLike[] = data.changed ?? [];
      const changedPathsNow = changed.map((item) => item.path);
      const agentInfo = data.agent ?? null;
      setMessages((prev) => {
        const withoutTemp = prev.filter((message) => message.id !== tempId && message.id !== tempAssistantId);
        const additions: StudioMessage[] = [];
        if (data.userMessage) additions.push(data.userMessage);
        if (data.assistantMessage) additions.push(data.assistantMessage);
        return [...withoutTemp, ...additions];
      });
      setFiles((data.files ?? []).length > 0 ? (data.files as StudioFile[]) : files);
      setWorkspaceHealth((prev) => ({ sandbox: "ready", preview: "ready", ...(prev ?? {}), ...(agentInfo?.recovered ? { retryable: false } : {}) }));
      if (agentInfo?.recovered) setLiveStage("Workspace restarted - edit retried and verified");
      else setLiveStage(null);
      if (data.project) setProject(data.project);
      setLastRun({
        tokensIn: Number(data.run?.token_input ?? 0),
        tokensOut: Number(data.run?.token_output ?? 0),
        cost: Number(data.run?.cost_estimate ?? 0),
        model: data.model?.display_name ?? "AI model",
      });
      if (changedPathsNow.length > 0) {
        setChangedPaths((prev) => Array.from(new Set([...prev, ...changedPathsNow])));
        setSourceRefreshKey((key) => key + 1);
        setEntitlements((prev) =>
          prev.map((item) =>
            item.feature === "ai_edits"
              ? {
                  ...item,
                  used_value:
                    typeof agentInfo?.editsRemaining === "number" && Number.isFinite(item.limit_value)
                      ? Math.max(0, item.limit_value - agentInfo.editsRemaining)
                      : item.used_value + (data.idempotent ? 0 : 1),
                }
              : item,
          ),
        );
        setPreviewKey((key) => key + 1);
        try {
          const previewResponse = await fetch(`/api/editor/projects/${projectId}/preview/refresh`, { method: "POST" });
          const previewJson = await previewResponse.json().catch(() => ({}));
          const nextPreviewUrl = previewJson?.data?.signedPreview?.url ?? previewJson?.data?.previewUrl;
          if (typeof nextPreviewUrl === "string" && nextPreviewUrl.length > 0) setPreviewUrl(nextPreviewUrl);
          setPreviewKey((key) => key + 1);
        } catch {
          // Preview refresh is best-effort; the verified edit already succeeded.
        }
        setBanner({
          tone: "success",
          text: agentInfo?.recovered
            ? `Workspace was restarting - retried your edit successfully. ${changed.length} file${changed.length === 1 ? "" : "s"} updated - ${changed.map((c) => c.path).join(", ")}. Preview refreshed.`
            : `${changed.length} file${changed.length === 1 ? "" : "s"} updated - ${changed.map((c) => c.path).join(", ")}. Preview refreshed.`,
        });
      } else {
        setBanner({ tone: "info", text: "The model replied without changing files. Read its suggestion in the chat and the requirement ledger." });
      }
    } catch (error) {
      setBanner({ tone: "error", text: error instanceof Error ? friendlyEditError(error.message) : "Network error while applying the edit. Your project was not changed by this request." });
      setLastFailedPrompt(prompt);
      await loadProject();
    } finally {
      setSending(false);
      setLiveStage(null);
      setLiveRequirementText(null);
      setActiveEditKey(null);
      textareaRef.current?.focus();
    }
  }

  async function sendFeedback(runId: string, rating: "good" | "bad") {
    if (feedbackBusy) return;
    setFeedbackBusy(runId);
    try {
      const response = await fetch(`/api/projects/${projectId}/feedback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId, rating }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: json?.error?.message ?? "Could not save feedback." });
        return;
      }
      setFeedback((prev) => ({ ...prev, [runId]: rating }));
      setBanner({ tone: "success", text: rating === "good" ? "Thanks — feedback recorded for model quality tuning." : "Thanks — feedback recorded. Try a more specific prompt or another admin-approved model." });
    } catch {
      setBanner({ tone: "error", text: "Network error while saving feedback." });
    } finally {
      setFeedbackBusy(null);
    }
  }

  async function openSignedPreview() {
    if (openingPreview) return;
    setOpeningPreview(true);
    try {
      const response = await fetch(`/api/studio/projects/${projectId}/preview/refresh`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        const friendly = friendlyEditError(json?.error?.message ?? "Could not create a preview link.");
        setBanner({ tone: "error", text: friendly });
        if (json?.error?.code === "SANDBOX_UNAVAILABLE") setLastFailedPrompt(null);
        setWorkspaceHealth((prev) => (prev ? { ...prev, sandbox: "failed", preview: "failed", retryable: true } : prev));
        return;
      }
      const signedUrl = json?.data?.signedPreview?.url ?? json?.data?.previewUrl;
      if (!signedUrl) {
        setBanner({ tone: "error", text: "Could not create a preview link." });
        return;
      }
      if (json?.data?.recovered) {
        setBanner({ tone: "success", text: "Workspace was restarting — preview binding recovered and refreshed." });
        setWorkspaceHealth((prev) => ({ sandbox: "ready", preview: "ready", ...(prev ?? {}) }));
      }
      window.open(signedUrl, "_blank", "noopener,noreferrer");
    } catch {
      setBanner({ tone: "error", text: "Network error while opening the signed preview." });
    } finally {
      setOpeningPreview(false);
    }
  }

  async function publish() {
    if (publishing) return;
    setPublishing(true);
    setBanner(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: publishProvider, idempotencyKey: newKey() }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: json?.error?.message ?? "Deployment failed." });
        setPublishOpen(false);
        // Reload deployment history to surface any failed record.
        const refreshed = await fetch(`/api/projects/${projectId}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
        if (refreshed?.data?.deployments) setDeployments(refreshed.data.deployments);
        return;
      }
      const deployment = json.data.deployment as StudioDeployment;
      setDeployments((prev) => [deployment, ...prev.filter((item) => item.id !== deployment.id)]);
      setProject(json.data.project as StudioProject);
      setPublishOpen(false);
      setDeployResult(deployment);
      setBanner({ tone: "success", text: deployment.url ? `Published to ${deployment.url}` : "Your site is live." });
    } catch {
      setBanner({ tone: "error", text: "Network error during deployment. Check your connection and try again." });
      setPublishOpen(false);
    } finally {
      setPublishing(false);
    }
  }

  async function rollback(deploymentId: string) {
    setRollbackBusy(deploymentId);
    setBanner(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deploymentId }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: json?.error?.message ?? "Could not promote that deployment." });
        return;
      }
      const updatedProject = json.data.project as StudioProject;
      setProject(updatedProject);
      setBanner({ tone: "success", text: "Deployment promoted to live. Visitors now receive this snapshot." });
    } catch {
      setBanner({ tone: "error", text: "Network error while promoting the deployment." });
    } finally {
      setRollbackBusy(null);
    }
  }

  async function restoreVersion(versionId: string) {
    setRestoringId(versionId);
    setBanner(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/files/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBanner({ tone: "error", text: json?.error?.message ?? "Could not restore that version." });
        return;
      }
      setFiles(json.data.files as StudioFile[]);
      setSourceRefreshKey((key) => key + 1);
      setPreviewKey((key) => key + 1);
      setChangedPaths((prev) => Array.from(new Set([...prev, json.data.restored.path])));
      try {
        const previewResponse = await fetch(`/api/studio/projects/${projectId}/preview/refresh`, { method: "POST" });
        const previewJson = await previewResponse.json().catch(() => ({}));
        const nextPreviewUrl = previewJson?.data?.signedPreview?.url ?? previewJson?.data?.previewUrl;
        if (typeof nextPreviewUrl === "string" && nextPreviewUrl.length > 0) setPreviewUrl(nextPreviewUrl);
      } catch {
        // Preview refresh is best-effort after restoring a version.
      }
      setBanner({ tone: "success", text: `Restored ${json.data.restored.path} to a new version. The previous history is still kept.` });
      setPayload((prev) => (prev ? { ...prev, files: json.data.files } : prev));
    } catch {
      setBanner({ tone: "error", text: "Network error while restoring the file version." });
    } finally {
      setRestoringId(null);
    }
  }

  if (loading && !payload) {
    return (
      <div className="studio-root">
        <div className="studio-loading">
          <span className="logo-btn" style={{ cursor: "default" }}>
            <LogoMark size={24} />
          </span>
          <div className="spinner lg" />
          <div>
            <strong style={{ fontWeight: 500 }}>Opening your Studio…</strong>
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>Loading files, model access and deployment history.</p>
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !payload || !project) {
    return (
      <div className="studio-root">
        <div className="studio-loading">
          <span className="badge danger" style={{ height: 34, padding: "0 14px" }}>
            <TriangleAlert size={14} /> Studio unavailable
          </span>
          <h1 style={{ margin: 0, fontSize: 34, fontWeight: 400, letterSpacing: "-0.04em" }}>We couldn&apos;t open this project.</h1>
          <p className="muted" style={{ margin: 0, maxWidth: 460 }}>{loadError ?? "The project may have been removed or belongs to another workspace."}</p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
            <button type="button" className="btn btn-primary" onClick={() => void loadProject()}>
              <RotateCw size={15} /> Try again
            </button>
            <Link href="/dashboard" className="btn btn-ghost">
              Back to dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const deployedUrl = project.deployed_url;
  const isPublished = Boolean(deployedUrl);
  const publishOptionCount = deployments.filter((d) => d.status === "ready").length;

  return (
    <div className="studio-root">
      <header className="studio-topbar">
        <div className="studio-topbar-left">
          <Link href="/dashboard" className="logo-btn" style={{ width: 40, height: 40, flexBasis: 40, borderRadius: 12 }} aria-label="Back to dashboard">
            <ArrowLeft size={17} />
          </Link>
          <span className="logo-box" style={{ width: 36, height: 36, borderRadius: 11, border: "1px solid var(--border)", background: "linear-gradient(180deg,#171717,#0c0c0c)", display: "grid", placeItems: "center", flex: "0 0 36px" }}>
            <LogoMark size={19} />
          </span>
          <div className="studio-project-name">
            <strong>{project.name}</strong>
            <span>
              {project.status.replace("_", " ")} · saved {formatRelativeTime(project.updated_at)} · {payload.org.plan} plan
            </span>
          </div>
        </div>
        <div className="studio-topbar-right">
          <span className="badge studio-hide-sm" title="Model access is controlled by the workspace admin">
            <Sparkles size={12} /> {models.length} model{models.length === 1 ? "" : "s"} allowed
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHistoryOpen(true)} disabled={deployments.length === 0 && !isPublished}>
            <History size={14} /> <span className="studio-hide-sm">Deployments</span> {deployments.length > 0 ? `(${deployments.length})` : ""}
          </button>
          <button type="button" className="btn btn-ghost btn-sm studio-hide-sm" onClick={() => void openSignedPreview()} disabled={openingPreview}>
            {openingPreview ? <Loader2 size={14} className="spin" /> : <Eye size={14} />} Preview
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setPublishOpen(true)}>
            <Rocket size={14} /> {isPublished ? "Republish" : "Publish"}
          </button>
        </div>
      </header>

      <div className="studio-mobile-tabs" role="tablist" aria-label="Studio panes">
        {([
          ["chat", "Chat", MessageSquare],
          ["preview", "Preview", Eye],
          ["code", "Code", Code2],
        ] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={mobileTab === id} className={`chip ${mobileTab === id ? "active" : ""}`} onClick={() => setMobileTab(id)}>
            <Icon size={13} /> {label}
          </button>
        ))}
      </div>

      <div
        ref={gridRef}
        className={`studio-grid${resizingPane ? " is-resizing" : ""}`}
        data-mobile={mobileTab}
        data-maximized={maximizedPane ?? undefined}
        style={{ ["--studio-chat-w" as string]: `${chatPaneWidth}px`, ["--studio-code-w" as string]: `${codePaneWidth}px` }}
      >
        {/* ---------------------------------------------------------------- CHAT */}
        <section className="studio-pane studio-chat" aria-label="AI editing chat">
          <div className="studio-pane-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Sparkles size={15} />
              <strong>Studio chat</strong>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {lastRun && (
                <span className="badge" title={`${lastRun.model} · last run tokens and estimated cost`}>
                  {lastRun.tokensIn + lastRun.tokensOut} tok · ₹{lastRun.cost.toFixed(4)}
                </span>
              )}
              <span className="badge">
                {remainingEdits === null ? "Unlimited" : `${remainingEdits} edit${remainingEdits === 1 ? "" : "s"} left`}
              </span>
              {remainingEdits === 0 && (
                <Link href="/pricing" className="badge warn" title="Upgrade to continue editing" style={{ textDecoration: "none" }}>
                  Upgrade
                </Link>
              )}
              <button
                type="button"
                className="studio-pane-icon-btn"
                onClick={() => setMaximizedPane((p) => (p === "chat" ? null : "chat"))}
                aria-label={maximizedPane === "chat" ? "Restore Studio chat" : "Maximize Studio chat"}
                title={maximizedPane === "chat" ? "Restore panel" : "Maximize panel"}
              >
                {maximizedPane === "chat" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </div>
          </div>

          {banner && (
            <div className={`studio-banner ${banner.tone === "info" ? "" : banner.tone}`} role="status" style={{ marginTop: 12 }}>
              {banner.tone === "error" ? <TriangleAlert size={14} style={{ flex: "0 0 auto", marginTop: 1 }} /> : banner.tone === "success" ? <CheckCircle2 size={14} style={{ flex: "0 0 auto", marginTop: 1 }} /> : <Info size={14} style={{ flex: "0 0 auto", marginTop: 1 }} />}
              <span style={{ flex: 1 }}>{banner.text}</span>
              {banner.tone === "error" && lastFailedPrompt && (
                <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 10px", fontSize: 11.5 }} onClick={() => void sendPrompt(lastFailedPrompt)} disabled={sending}>
                  <RotateCw size={12} /> Retry
                </button>
              )}
              <button type="button" onClick={() => setBanner(null)} aria-label="Dismiss message" style={{ background: "none", border: 0, color: "inherit", padding: 0, display: "grid", placeItems: "center" }}>
                <X size={13} />
              </button>
            </div>
          )}

          {workspaceHealth?.sandbox === "failed" && (
            <div className="studio-banner warn" role="status" style={{ marginTop: 12 }}>
              <TriangleAlert size={14} />
              <span style={{ flex: 1 }}>Workspace temporarily unavailable — retry.</span>
              <button type="button" className="btn btn-ghost btn-sm" style={{ height: 26, padding: "0 10px", fontSize: 11.5 }} onClick={() => void retryWorkspace()} disabled={retryingWorkspace}>
                {retryingWorkspace ? <Loader2 size={12} className="spin" /> : <RotateCw size={12} />} Retry
              </button>
            </div>
          )}
          {workspaceHealth?.sandbox === "recovering" && workspaceHealth.preview !== "ready" && (
            <div className="studio-banner" role="status" style={{ marginTop: 12 }}>
              <Loader2 size={14} className="spin" /> Preparing workspace…
            </div>
          )}

          {!payload.flags.deployments && (
            <div className="studio-banner warn" style={{ marginTop: 12 }}>
              <TriangleAlert size={14} /> Publishing is temporarily disabled by the platform admin.
            </div>
          )}

          <div className="chat-scroll" ref={chatScrollRef}>
            {messages.map((message) => {
              const changes = messageChanges(message);
              const isUser = message.role === "user";
              const agent = !isUser && message.role === "assistant" ? agentMeta(message) : null;
              const flags = verificationFlags(agent?.verification);
              const stageList = agent?.stages ?? [];
              return (
                <div key={message.id} className={`chat-msg ${isUser ? "user" : message.role === "system" ? "system" : "assistant"}`}>
                  {!isUser && (
                    <span className="msg-avatar" aria-hidden="true">
                      <Sparkles size={13} />
                    </span>
                  )}
                  <div className="msg-bubble" style={message.pending ? { opacity: 0.7 } : undefined}>
                    {message.content}
                    {message.role === "assistant" && typeof message.tool_calls?.[0]?.undoCheckpoint === "string" && (
                      <UndoEdit projectId={projectId} checkpointId={message.tool_calls[0].undoCheckpoint} refresh={() => {
                        setSourceRefreshKey(k => k + 1); setPreviewKey(k => k + 1); void loadProject();
                      }} />
                    )}
                    {changes.length > 0 && (
                      <div className="msg-meta">
                        {changes.map((change) => (
                          <span key={`${message.id}-${change.path}`} className="msg-file-chip" title={change.summary}>
                            <FileText size={11} /> {change.path}
                          </span>
                        ))}
                      </div>
                    )}
                    {agent && stageList.length > 0 && (
                      <div className="msg-meta" aria-label="Edit stages">
                        {stageList.slice(-6).map((stage, index) => (
                          <span key={`${message.id}-stage-${index}`} className={`badge ${stage.status === "completed" ? "success" : stage.status === "failed" ? "danger" : stage.status === "running" ? "info" : ""}`} style={{ fontSize: 10.5 }} title={stage.detail ?? stage.stage}>
                            {stage.stage === "planning" ? "Planning" : stage.stage === "context" || stage.stage === "reading" ? "Reading source" : stage.stage === "editing" ? "Editing" : stage.stage === "building" ? "Building" : stage.stage === "verifying" ? "Verifying" : stage.stage === "retrying" ? "Retrying" : stage.stage === "completed" ? "Done" : stage.stage}
                          </span>
                        ))}
                      </div>
                    )}
                    {(agent?.modeLabel || (agent?.verification && (flags.build !== null || flags.preview !== null || flags.tests !== null))) && (
                      <div className="msg-meta" aria-label="Verification">
                        {agent?.modeLabel && (
                          <span className="badge" title={typeof agent.modeConfidence === "number" ? `${agent.modeLabel} mode (${Math.round(agent.modeConfidence * 100)}% confidence)` : `${agent.modeLabel} mode`}>
                            {agent.modeLabel}
                          </span>
                        )}
                        {agent?.verification && flags.build !== null && <span className={`badge ${flags.build ? "success" : "danger"}`}>Build {flags.build ? "✓" : "✗"}</span>}
                        {agent?.verification && flags.preview !== null && <span className={`badge ${flags.preview ? "success" : "danger"}`}>Preview {flags.preview ? "✓" : "✗"}</span>}
                        {agent?.verification && flags.tests !== null && <span className={`badge ${flags.tests ? "success" : "danger"}`}>Tests {flags.tests ? "✓" : "✗"}</span>}
                        {agent?.recovered && <span className="badge info">Workspace recovered</span>}
                      </div>
                    )}
                    {!isUser && message.role === "assistant" && message.run_id && !message.pending && (
                      <div className="msg-meta">
                        <button
                          type="button"
                          className="suggestion-chip"
                          style={{ height: 26, opacity: feedback[message.run_id] && feedback[message.run_id] !== "good" ? 0.5 : 1 }}
                          disabled={feedbackBusy === message.run_id}
                          onClick={() => void sendFeedback(message.run_id as string, "good")}
                        >
                          {feedback[message.run_id] === "good" ? "✓ Good edit" : "Good edit"}
                        </button>
                        <button
                          type="button"
                          className="suggestion-chip"
                          style={{ height: 26, opacity: feedback[message.run_id] && feedback[message.run_id] !== "bad" ? 0.5 : 1 }}
                          disabled={feedbackBusy === message.run_id}
                          onClick={() => void sendFeedback(message.run_id as string, "bad")}
                        >
                          {feedback[message.run_id] === "bad" ? "✓ Not quite" : "Not quite"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="chat-msg assistant">
                <span className="msg-avatar" aria-hidden="true">
                  <Sparkles size={13} />
                </span>
                <div className="msg-bubble">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                    <span className="typing-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    {liveMode ? `${liveMode.charAt(0).toUpperCase()}${liveMode.slice(1)} mode · ` : ""}
                    {liveStage ? liveStage : "Applying your edit, versioning files and verifying the preview…"}
                  </span>
                  {liveRequirementText && <span className="faint" style={{ display: "block", marginTop: 6, fontSize: 11.5 }}>{liveRequirementText}</span>}
                  <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 8, height: 28 }} onClick={() => void cancelActiveEdit()} disabled={!activeEditKey}>
                    <X size={12} /> Cancel run
                  </button>
                </div>
              </div>
            )}
          </div>

          {!sending && messages.length <= 2 && (
            <div className="chat-suggestions">
              {suggestions.map((suggestion) => (
                <button key={suggestion} type="button" className="suggestion-chip" onClick={() => void sendPrompt(suggestion)}>
                  {suggestion}
                </button>
              ))}
            </div>
          )}

          {models.length === 0 && (
            <div className="studio-banner warn">
              <TriangleAlert size={14} /> No AI model is enabled for your plan. Ask the platform admin to enable one.
            </div>
          )}

          {composerOpen ? (
            <div className="chat-composer">
              <div className="composer-close-bar">
                <span className="composer-close-title">Composer</span>
                <button
                  type="button"
                  className="studio-pane-icon-btn"
                  onClick={() => setComposerOpen(false)}
                  aria-label="Close composer panel"
                  title="Close composer"
                >
                  <X size={14} />
                </button>
              </div>
              <ComposerReview key={projectId} projectId={projectId} disabled={sending} onApplied={(paths) => {
              setSourceRefreshKey(key => key + 1);
              setPreviewKey(key => key + 1);
              void loadProject().then(() => { if (paths[0]) setActiveFile(paths[0]); });
            }} />
            <SmartComposerPanel
              key={`smart-${projectId}`}
              projectId={projectId}
              disabled={sending}
              history={messages.filter((m): m is typeof m & { role: "user" | "assistant" } => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role, content: m.content }))}
              onApplied={(paths) => {
                setSourceRefreshKey((key) => key + 1);
                setPreviewKey((key) => key + 1);
                void loadProject().then(() => { if (paths[0]) setActiveFile(paths[0]); });
              }}
            />
            <ImageAnalyzerPanel
              key={`vision-${projectId}`}
              projectId={projectId}
              disabled={sending}
              onApplied={(paths) => {
                setSourceRefreshKey((key) => key + 1);
                setPreviewKey((key) => key + 1);
                void loadProject().then(() => { if (paths[0]) setActiveFile(paths[0]); });
              }}
            />
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  void sendPrompt();
                }
              }}
              placeholder="Describe what to change — colours, copy, headline, button text, type style, or a section to hide…"
              rows={3}
              maxLength={8000}
              aria-label="Prompt for the Studio"
              disabled={sending}
            />
            <div className="composer-bar">
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <select
                  className="select"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as StudioMode)}
                  aria-label="Studio mode"
                  disabled={sending}
                  title="Auto classifies each request. Lock a mode to force Chat, Explain, Review, Build, Debug, Test or Terminal behavior."
                  style={{ maxWidth: 104 }}
                >
                  {STUDIO_MODES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={selectedModelId}
                  onChange={(event) => setSelectedModelId(event.target.value)}
                  aria-label="AI model"
                  disabled={sending || models.length === 0}
                  title={selectedModel?.description}
                >
                  {models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.displayName}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="faint studio-hide-sm" style={{ fontSize: 11 }}>⌘/Ctrl + ↵</span>
                <button type="button" className="send-btn" onClick={() => void sendPrompt()} disabled={sending || input.trim().length < 2 || models.length === 0 || workspaceHealth?.sandbox === "failed"} aria-label="Send prompt">
                  {sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
                </button>
              </div>
            </div>
          </div>
          ) : (
            <div className="composer-reopen-bar">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setComposerOpen(true)}
                aria-label="Open composer panel"
              >
                <Sparkles size={13} /> Open Composer
              </button>
            </div>
          )}
        </section>

        <button
          type="button"
          className="studio-resizer"
          aria-label="Resize Studio chat and preview panels"
          title="Drag to resize chat & preview (double-click to reset)"
          onPointerDown={startPaneResize("chat")}
          onDoubleClick={() => setChatPaneWidth(340)}
        />

        {/* ------------------------------------------------------------- PREVIEW */}
        <section className="studio-pane studio-preview" aria-label="Live preview">
          <div className="preview-toolbar">
            <div className="preview-toolbar-group">
              <div className="seg" role="group" aria-label="Preview width">
                <button type="button" className={device === "desktop" ? "active" : ""} onClick={() => setDevice("desktop")} aria-label="Desktop preview" title="Desktop">
                  <Monitor size={15} />
                </button>
                <button type="button" className={device === "tablet" ? "active" : ""} onClick={() => setDevice("tablet")} aria-label="Tablet preview" title="Tablet">
                  <Tablet size={15} />
                </button>
                <button type="button" className={device === "mobile" ? "active" : ""} onClick={() => setDevice("mobile")} aria-label="Mobile preview" title="Mobile">
                  <Smartphone size={15} />
                </button>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refreshPreview()}>
                <RotateCw size={13} /> <span className="studio-hide-sm">Refresh</span>
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openSignedPreview()} disabled={openingPreview}>
                <ExternalLink size={13} /> <span className="studio-hide-sm">Open signed preview</span>
              </button>
            </div>
            <div className="preview-toolbar-group">
              <button type="button" className="btn btn-ghost btn-sm" disabled={!previewUrl} aria-pressed={inspect} onClick={() => { setInspect(!inspect); setElement(null); }}>{inspect ? "Stop inspecting" : "Inspect"}</button>
              {isPublished && deployedUrl && (
                <a href={deployedUrl} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                  <Globe size={13} /> <span className="studio-hide-sm">Live site</span>
                </a>
              )}
              {workspaceHealth?.sandbox === "recovering" && workspaceHealth.preview !== "ready" && <span className="badge warn">Preparing workspace</span>}
              {workspaceHealth?.sandbox === "failed" && <span className="badge danger">Workspace unavailable</span>}
              <span className="badge success">
                <span className="dot" /> Preview live
              </span>
              <button
                type="button"
                className="studio-pane-icon-btn"
                onClick={() => setMaximizedPane((p) => (p === "preview" ? null : "preview"))}
                aria-label={maximizedPane === "preview" ? "Restore Live preview" : "Maximize Live preview"}
                title={maximizedPane === "preview" ? "Restore panel" : "Maximize panel"}
              >
                {maximizedPane === "preview" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </div>
          </div>
          {inspect && element && (
            <div className="studio-inspect-drawer" role="region" aria-label="Inspect element editor">
              <ComposerReview key={JSON.stringify(element)} projectId={projectId} disabled={sending} element={element} onApplied={() => {
                setElement(null); setInspect(false); setPreviewKey(v => v + 1); setSourceRefreshKey(v => v + 1); void loadProject();
              }} />
            </div>
          )}
          <div className="preview-stage">
            <div className={`preview-frame ${device}`}>
              <iframe
                key={`${previewKey}-${device}`}
                title="Project preview"
                ref={previewFrame}
                {...(previewUrl ? { src: `${previewUrl}${previewUrl.includes("?") ? "&" : "?"}v=${previewKey}${inspect ? "&inspect=1" : ""}` } : { srcDoc: fallbackPreviewHtml })}
                sandbox="allow-scripts allow-forms allow-popups allow-modals"
              />
            </div>
          </div>
          <div className="preview-note">
            <Info size={12} />
            <span>
              Generated scripts run in an opaque-origin iframe — they cannot access platform cookies, storage or signed-in APIs. Last published:{" "}
              {deployments.find((d) => d.id === project.current_deployment_id)?.created_at ? formatRelativeTime(deployments.find((d) => d.id === project.current_deployment_id)?.created_at) : "not yet"}.
            </span>
          </div>
        </section>

        <button
          type="button"
          className="studio-resizer"
          aria-label="Resize preview and workspace panels"
          title="Drag to resize preview & workspace (double-click to reset)"
          onPointerDown={startPaneResize("code")}
          onDoubleClick={() => setCodePaneWidth(300)}
        />

        {/* ---------------------------------------------------------------- CODE */}
        <aside className="studio-pane studio-code" aria-label="Read-only source explorer and workspace tools">
          <div className="studio-pane-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Code2 size={15} />
              <strong>Workspace</strong>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="badge">{files.length} file{files.length === 1 ? "" : "s"}</span>
              <button
                type="button"
                className="studio-pane-icon-btn"
                onClick={() => setMaximizedPane((p) => (p === "code" ? null : "code"))}
                aria-label={maximizedPane === "code" ? "Restore Workspace" : "Maximize Workspace"}
                title={maximizedPane === "code" ? "Restore panel" : "Maximize panel"}
              >
                {maximizedPane === "code" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
            </div>
          </div>
          <div className="file-pills" role="tablist" aria-label="Workspace panels" style={{ marginBottom: 10, flexWrap: "wrap" }}>
            {([["source","Source"],["harness","Harness"],["history","History"],["tasks","Tasks"],["assets","Assets"],["knowledge","Knowledge"],["database","Database"],["files","Versions"]] as Array<["source" | "harness" | "history" | "tasks" | "assets" | "knowledge" | "database" | "files", string]>).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={rightTab === id}
                className={`file-pill ${rightTab === id ? "active" : ""}`}
                onClick={() => setRightTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="code-scroll">
            {rightTab === "files" ? (
              <>
                <div>
                  <div className="file-pills" role="tablist" aria-label="Project files">
                    {files.map((file) => (
                      <button key={file.path} type="button" role="tab" aria-selected={file.path === activeFile} className={`file-pill ${file.path === activeFile ? "active" : ""}`} onClick={() => setActiveFile(file.path)}>
                        {changedPaths.includes(file.path) && <span className="changed-dot" title="Changed in this session" />}
                        {file.path}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "12px 2px 8px" }}>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {activeFileData ? `v${activeFileData.version} - ${((activeFileData.bytes ?? activeFileData.content?.length ?? 0) / 1024).toFixed(1)} KB - preview the source in the Source tab` : "No file selected"}
                    </span>
                  </div>
                </div>
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <strong style={{ fontSize: 12.5, fontWeight: 500, display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <History size={13} /> Version history
                    </strong>
                    <span className="faint" style={{ fontSize: 11 }}>latest {versions.length}</span>
                  </div>
                  {versionsLoading ? (
                    <div className="faint" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 7 }}>
                      <Loader2 size={12} className="spin" /> Loading versions...
                    </div>
                  ) : versions.length === 0 ? (
                    <p className="faint" style={{ fontSize: 12 }}>No saved versions yet. Versions appear after an AI edit or restore.</p>
                  ) : (
                    <div className="version-list">
                      {versions.slice(0, 8).map((version) => {
                        const isCurrent = version.version === activeFileData?.version;
                        return (
                          <div key={version.id} className="version-row">
                            <div className="v-meta">
                              <b>
                                v{version.version} - {version.created_by_ai ? "AI edit" : "Manual"}
                                {isCurrent ? " - current" : ""}
                              </b>
                              <span>
                                <Clock size={10} style={{ display: "inline", marginRight: 3 }} />
                                {formatRelativeTime(version.created_at)} - {((version.bytes ?? version.content?.length ?? 0) / 1024).toFixed(1)} KB
                              </span>
                            </div>
                            {!isCurrent && (
                              <button type="button" className="btn btn-ghost btn-sm" style={{ height: 30, padding: "0 10px", fontSize: 11.5 }} onClick={() => void restoreVersion(version.id)} disabled={restoringId === version.id}>
                                {restoringId === version.id ? <Loader2 size={12} className="spin" /> : <Undo2 size={12} />}
                                Restore
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <StudioRightPane
                tab={rightTab}
                projectId={projectId}
                refreshKey={sourceRefreshKey}
                onAskSelection={(prompt) => {
                  setInput(prompt);
                  textareaRef.current?.focus();
                }}
                onWorkspaceChanged={() => {
                  setSourceRefreshKey(key => key + 1);
                  void loadProject();
                  setPreviewKey((key) => key + 1);
                }}
              />
            )}
          </div>
        </aside>
      </div>

      {/* ------------------------------------------------------------- PUBLISH MODAL */}
      {publishOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Publish project" onClick={() => (publishing ? null : setPublishOpen(false))}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>{isPublished ? "Publish a new version" : "Publish your site"}</h3>
                <p>We verify your files, capture an immutable snapshot and make it live. Your current deployment stays live until the new one is ready.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close publish dialog" onClick={() => setPublishOpen(false)} disabled={publishing}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label htmlFor="deploy-provider">Hosting provider</label>
                <select id="deploy-provider" className="select" value={publishProvider} onChange={(event) => setPublishProvider(event.target.value as "local" | "vercel")} disabled={publishing}>
                  <option value="local">ABHIBHIDEVELOPER Hosting · CSP-sandboxed, instant, rollback-ready</option>
                  <option value="vercel">Vercel · static deployment API (needs VERCEL_TOKEN)</option>
                </select>
                <span className="hint">The provider can be changed per deployment by the workspace admin. Vercel returns an external HTTPS URL; ABHIBHIDEVELOPER Hosting serves the snapshot at /sites/&lt;projectId&gt;.</span>
              </div>
              <dl className="kv">
                <dt>Project</dt>
                <dd>{project.name}</dd>
                <dt>Files in snapshot</dt>
                <dd>{files.length} · {files.find((f) => f.path === "index.html") ? `${(((files.find((f) => f.path === "index.html")?.bytes) ?? 0) / 1024).toFixed(1)} KB index.html` : "index.html missing"}</dd>
                <dt>Entitlement</dt>
                <dd>{entitlements.find((e) => e.feature === "deployments") ? `${entitlements.find((e) => e.feature === "deployments")!.used_value} of ${entitlements.find((e) => e.feature === "deployments")!.limit_value} used this month` : "deployments"}</dd>
                <dt>Previous deployments</dt>
                <dd>{publishOptionCount} ready snapshot{publishOptionCount === 1 ? "" : "s"} kept in history</dd>
              </dl>
              <div className="alert info">
                <Info size={15} style={{ flex: "0 0 auto", marginTop: 2 }} />
                <span>Published pages are served with a strict CSP sandbox and <code>connect-src &apos;none&apos;</code>, so generated scripts cannot call signed-in platform APIs.</span>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setPublishOpen(false)} disabled={publishing}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void publish()} disabled={publishing || !payload.flags.deployments}>
                {publishing ? <Loader2 size={16} className="spin" /> : <Rocket size={16} />}
                {publishing ? "Building & publishing…" : isPublished ? "Publish new version" : "Publish to the internet"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deployResult && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Site published" onClick={() => setDeployResult(null)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="badge success" style={{ marginBottom: 12 }}>
                  <Check size={12} /> Deployment ready
                </span>
                <h3>Your site is live.</h3>
                <p>Share the URL below or connect a custom domain from the dashboard.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setDeployResult(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div style={{ display: "flex", gap: 8, alignItems: "center", padding: 12, borderRadius: 14, border: "1px solid var(--border)", background: "rgba(255,255,255,.035)" }}>
                <Link2 size={15} style={{ flex: "0 0 auto", color: "var(--muted)" }} />
                <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{deployResult.url}</span>
                {deployResult.url && <CopyButton text={deployResult.url} label="Copy" />}
              </div>
              <dl className="kv">
                <dt>Deployment ID</dt>
                <dd className="mono" style={{ fontSize: 12 }}>{deployResult.id}</dd>
                <dt>Provider</dt>
                <dd>{deployResult.provider}</dd>
                <dt>Status</dt>
                <dd>{deployResult.status}</dd>
                <dt>Custom domain</dt>
                <dd>
                  <Link href="/dashboard/domains" style={{ textDecoration: "underline" }}>Connect a domain →</Link>
                </dd>
              </dl>
              {deployResult.logs && (
                <div className="code-block" style={{ marginBottom: 0 }}>
                  <div className="code-block-head">
                    <span>deploy.log</span>
                    <CopyButton text={deployResult.logs} label="Copy log" />
                  </div>
                  <pre>{deployResult.logs}</pre>
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setDeployResult(null)}>
                Keep editing
              </button>
              {deployResult.url && (
                <a href={deployResult.url} target="_blank" rel="noreferrer" className="btn btn-primary">
                  <ExternalLink size={15} /> Open live site
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {historyOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Deployment history" onClick={() => setHistoryOpen(false)}>
          <div className="modal wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>Deployments</h3>
                <p>Every publish is an immutable snapshot. Promote any ready deployment to make it the live version — that is instant rollback.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close deployment history" onClick={() => setHistoryOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              {deployments.length === 0 ? (
                <div className="empty-state" style={{ padding: "34px 20px" }}>
                  <Globe size={24} style={{ color: "var(--muted)" }} />
                  <h3 style={{ fontSize: 18 }}>No deployments yet.</h3>
                  <p>Close this panel and press Publish to create your first live snapshot.</p>
                </div>
              ) : (
                <div style={{ display: "grid", gap: 10 }}>
                  {deployments.map((deployment) => {
                    const isCurrent = deployment.id === project.current_deployment_id;
                    return (
                      <div key={deployment.id} style={{ padding: 16, borderRadius: 18, border: `1px solid ${isCurrent ? "rgba(126,226,168,.32)" : "var(--border)"}`, background: isCurrent ? "rgba(80,220,140,.05)" : "rgba(255,255,255,.025)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                              <span className={`badge ${deployment.status === "ready" ? "success" : deployment.status === "failed" ? "danger" : "warn"}`}>{deployment.status}</span>
                              {isCurrent && <span className="badge info">Live now</span>}
                              <span className="badge">{deployment.provider}</span>
                              <span className="faint" style={{ fontSize: 12 }}>{formatRelativeTime(deployment.created_at)}</span>
                            </div>
                            {deployment.url ? (
                              <a href={deployment.url} target="_blank" rel="noreferrer" className="mono" style={{ fontSize: 12, color: "#cfd8ff", wordBreak: "break-all", textDecoration: "underline" }}>
                                {deployment.url}
                              </a>
                            ) : (
                              <span className="faint" style={{ fontSize: 12 }}>No URL recorded</span>
                            )}
                          </div>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {deployment.status === "ready" && !isCurrent && (
                              <button type="button" className="btn btn-primary btn-sm" onClick={() => void rollback(deployment.id)} disabled={rollbackBusy === deployment.id}>
                                {rollbackBusy === deployment.id ? <Loader2 size={13} className="spin" /> : <Undo2 size={13} />}
                                Make live
                              </button>
                            )}
                            {deployment.url && (
                              <a href={deployment.url} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                                <ExternalLink size={13} /> Open
                              </a>
                            )}
                          </div>
                        </div>
                        {deployment.logs && (
                          <details style={{ marginTop: 10 }}>
                            <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--muted)" }}>View build & deploy log</summary>
                            <pre className="code-view" style={{ marginTop: 8, maxHeight: 180 }}>{deployment.logs}</pre>
                          </details>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setHistoryOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
