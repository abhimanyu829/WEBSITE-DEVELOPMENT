import { getStore } from "@getlayers/db";
import type { AuthContext } from "@getlayers/shared";
import { createEditorSession, listEditorSessions, type EditorSessionView } from "@/features/agent/sessions";

let sessionQueue: Promise<unknown> = Promise.resolve();

function withStudioSessionLock<T>(fn: () => Promise<T>): Promise<T> {
  // Layout and page server components render concurrently; serialize the
  // lookup/create so one project never receives two active sessions.
  const next = sessionQueue.catch(() => undefined).then(fn);
  sessionQueue = next.then(() => undefined, () => undefined);
  return next;
}

/** Returns the user's active session for a project, creating one when none exists (server-side). */
export async function ensureStudioSession(auth: AuthContext, projectId: string): Promise<EditorSessionView> {
  return withStudioSessionLock(async () => {
    const sessions = await listEditorSessions(auth.orgId, auth.userId);
    const existing = sessions.find((session) => session.projectId === projectId && ["ACTIVE", "IDLE", "RECONNECTING"].includes(session.status));
    if (existing) return existing;
    return createEditorSession({ auth, projectId });
  });
}

export async function latestStudioSession(auth: AuthContext, projectId: string): Promise<EditorSessionView | null> {
  const sessions = await listEditorSessions(auth.orgId, auth.userId);
  return sessions.find((session) => session.projectId === projectId) ?? null;
}

/**
 * Resolves the session rendered in the Studio editor. When the latest session
 * exists (including TERMINATED), it is returned as-is so the toolbar can show
 * the terminated state and the explicit "Start new session" action; a new
 * session is created only when the project has never had one.
 */
export async function resolveStudioSession(auth: AuthContext, projectId: string): Promise<EditorSessionView> {
  return withStudioSessionLock(async () => {
    const sessions = await listEditorSessions(auth.orgId, auth.userId);
    const latest = sessions.find((session) => session.projectId === projectId);
    if (latest) return latest;
    return createEditorSession({ auth, projectId });
  });
}

export async function projectSummaryForStudio(orgId: string, projectId: string): Promise<{ fileCount: number; manifestSummary: Record<string, unknown> | null; previewAvailable: boolean; themeTokens: Record<string, string> }> {
  const store = getStore();
  const files = await store.getProjectFiles(projectId);
  const index = files.find((file) => file.path === "index.html")?.content ?? "";
  const tokens: Record<string, string> = {};
  for (const key of ["--bg", "--ink", "--accent", "--accent-2", "--radius", "--font-display"]) {
    const match = new RegExp(`${key.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:\\s*([^;]+);`).exec(index);
    if (match?.[1]) tokens[key] = match[1].trim().slice(0, 60);
  }
  const manifest = await store.list<Record<string, unknown>>("project_intelligence_manifests", { org_id: orgId, project_id: projectId }, { orderBy: "version", ascending: false, limit: 1 });
  const raw = manifest[0]?.manifest as Record<string, unknown> | undefined;
  const summary = raw
    ? {
        languages: raw.languages ?? [],
        frontendFramework: raw.frontendFramework ?? null,
        backendFramework: raw.backendFramework ?? null,
        packageManager: raw.dependencyManager ?? null,
        orm: raw.orm ?? null,
        testFramework: raw.testingFramework ?? null,
        renderingStrategy: raw.renderingStrategy ?? "unknown",
        routingArchitecture: raw.routingArchitecture ?? "unknown",
      }
    : null;
  return { fileCount: files.length, manifestSummary: summary, previewAvailable: false, themeTokens: tokens };
}
