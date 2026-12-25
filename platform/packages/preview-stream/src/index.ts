import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { AppError } from "@getlayers/shared";

export type PreviewState = "starting" | "running" | "idle" | "closed" | "failed";

export interface PreviewViewport {
  name: string;
  width: number;
  height: number;
}

export const PREVIEW_VIEWPORTS: Record<string, PreviewViewport> = {
  desktop: { name: "desktop", width: 1440, height: 900 },
  tablet: { name: "tablet", width: 768, height: 1024 },
  mobile: { name: "mobile", width: 375, height: 812 },
};

export function resolveViewport(input: { viewport?: string | null; width?: number | null; height?: number | null }): PreviewViewport {
  if (input.viewport && Object.hasOwn(PREVIEW_VIEWPORTS, input.viewport)) return PREVIEW_VIEWPORTS[input.viewport]!;
  const rawWidth = Number(input.width ?? 1440);
  const rawHeight = Number(input.height ?? 900);
  const width = Number.isFinite(rawWidth) ? Math.max(200, Math.min(4000, Math.trunc(rawWidth))) : 1440;
  const height = Number.isFinite(rawHeight) ? Math.max(200, Math.min(4000, Math.trunc(rawHeight))) : 900;
  return { name: "custom", width, height };
}

export interface PreviewStreamProvider {
  readonly name: string;
  start(input: { sessionId: string; editorSessionId: string; projectId: string; viewport: PreviewViewport }): Promise<{ providerSessionId: string; streamUrl: string }>;
  input(input: { providerSessionId: string; event: PreviewInputEvent }): Promise<void>;
  resize(input: { providerSessionId: string; viewport: PreviewViewport }): Promise<void>;
  reload(input: { providerSessionId: string }): Promise<void>;
  close(input: { providerSessionId: string }): Promise<void>;
  health?(): Promise<{ ok: boolean; detail: string }>;
}

export const previewInputEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), x: z.number().min(0).max(8000), y: z.number().min(0).max(8000) }),
  z.object({ type: z.literal("move"), x: z.number().min(0).max(8000), y: z.number().min(0).max(8000) }),
  z.object({ type: z.literal("scroll"), deltaY: z.number().min(-10000).max(10000) }),
  z.object({ type: z.literal("key"), key: z.string().min(1).max(40) }),
  z.object({ type: z.literal("text"), text: z.string().max(2000) }),
]);
export type PreviewInputEvent = z.infer<typeof previewInputEventSchema>;

export function hashTicket(ticket: string): string {
  return createHash("sha256").update(ticket).digest("hex");
}

/** Constant-time comparison of a raw preview ticket against a stored SHA-256 hash. */
export function verifyPreviewTicketHash(ticket: string | null | undefined, expectedHash: string): boolean {
  if (!ticket || !expectedHash) return false;
  const actual = Buffer.from(hashTicket(ticket), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length || actual.length === 0) return false;
  return timingSafeEqual(actual, expected);
}

export function generatePreviewTicket(): string {
  return `pv_${randomBytes(24).toString("base64url")}`;
}

export function validatePreviewInput(input: unknown): PreviewInputEvent {
  const parsed = previewInputEventSchema.safeParse(input);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", "Unsupported preview input event.", 400);
  return parsed.data;
}

/** Only opaque media/frame stream content types may be proxied to the preview iframe. */
export function isAllowedPreviewStreamContentType(contentType: string | null | undefined): boolean {
  const value = String(contentType ?? "multipart/x-mixed-replace; boundary=frame").toLowerCase().trim();
  const mediaType = value.split(";")[0]?.trim() ?? "";
  const allowed = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/avif",
    "video/webm",
    "video/mp4",
    "application/octet-stream",
    "multipart/x-mixed-replace",
  ]);
  if (!allowed.has(mediaType)) return false;
  if (mediaType === "image/svg+xml" || mediaType.includes("html") || mediaType.includes("javascript")) return false;
  return true;
}

export interface PreviewSessionRecord {
  id: string;
  editorSessionId: string;
  projectId: string;
  streamUrl: string;
  providerStreamUrl: string;
  streamTokenHash: string;
  provider: string;
  providerSessionId: string;
  browserState: PreviewState;
  viewport: PreviewViewport;
  createdAt: string;
  expiresAt: string;
  lastActivityAt: string;
  closedAt: string | null;
  failureReason: string | null;
}

export interface PreviewSessionStore {
  insert(record: PreviewSessionRecord): Promise<void>;
  update(id: string, patch: Partial<PreviewSessionRecord>): Promise<void>;
  get(id: string): Promise<PreviewSessionRecord | null>;
}

/**
 * Source-safe remote preview session manager (Phase 29).
 * The user receives an opaque stream URL plus a short-lived, session-bound ticket.
 * The app's HTML/JS/CSS is never delivered to the browser; the remote browser renders
 * inside the configured stream provider and only frames travel over the ticket channel.
 */
export class PreviewSessionManager {
  private readonly ttlMs: number;
  constructor(
    private readonly provider: PreviewStreamProvider,
    private readonly store: PreviewSessionStore,
    options: { ttlSeconds?: number } = {},
  ) {
    this.ttlMs = Math.max(60, options.ttlSeconds ?? 1800) * 1000;
  }

  async create(input: { id: string; editorSessionId: string; projectId: string; viewport?: string | null; width?: number | null; height?: number | null; publicBasePath?: string }): Promise<{ session: PreviewSessionRecord; ticket: string }> {
    const viewport = resolveViewport({ viewport: input.viewport ?? null, width: input.width ?? null, height: input.height ?? null });
    const started = await this.provider.start({ sessionId: input.id, editorSessionId: input.editorSessionId, projectId: input.projectId, viewport });
    const ticket = generatePreviewTicket();
    const now = new Date();
    const expires = new Date(now.getTime() + this.ttlMs);
    const publicPath = input.publicBasePath ?? `/api/editor/preview/stream/${input.id}`;
    const record: PreviewSessionRecord = {
      id: input.id,
      editorSessionId: input.editorSessionId,
      projectId: input.projectId,
      streamUrl: `${publicPath}?ticket=${encodeURIComponent(ticket)}`,
      providerStreamUrl: started.streamUrl,
      streamTokenHash: hashTicket(ticket),
      provider: this.provider.name,
      providerSessionId: started.providerSessionId,
      browserState: "running",
      viewport,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      lastActivityAt: now.toISOString(),
      closedAt: null,
      failureReason: null,
    };
    await this.store.insert(record);
    return { session: record, ticket };
  }

  async getForProject(id: string, projectId: string): Promise<PreviewSessionRecord> {
    const session = await this.store.get(id);
    if (!session || session.projectId !== projectId) throw new AppError("NOT_FOUND", "Preview session not found.", 404);
    if (session.browserState === "closed" || session.closedAt) throw new AppError("SESSION_TERMINATED", "Preview session is closed.", 410);
    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      await this.close(session.id);
      throw new AppError("SESSION_TERMINATED", "Preview session expired. Start a new preview session.", 410);
    }
    return session;
  }

  /** Ticket checks are bound to session AND project; a leaked URL is useless without an active matching session. */
  async validateStreamTicket(input: { sessionId: string; projectId: string; ticket: string | null }): Promise<PreviewSessionRecord> {
    if (!input.ticket) throw new AppError("UNAUTHENTICATED", "Preview stream ticket is required.", 401);
    const session = await this.getForProject(input.sessionId, input.projectId);
    if (!verifyPreviewTicketHash(input.ticket, session.streamTokenHash)) throw new AppError("FORBIDDEN", "Preview stream ticket is invalid.", 403);
    await this.touch(session.id);
    return session;
  }

  async relayInput(id: string, projectId: string, rawEvent: unknown): Promise<void> {
    const session = await this.getForProject(id, projectId);
    const event = validatePreviewInput(rawEvent);
    await this.provider.input({ providerSessionId: session.providerSessionId, event });
    await this.touch(id);
  }

  async refresh(id: string, projectId: string): Promise<PreviewSessionRecord> {
    const session = await this.getForProject(id, projectId);
    await this.provider.reload({ providerSessionId: session.providerSessionId });
    await this.touch(id);
    return { ...session, lastActivityAt: new Date().toISOString() };
  }

  async resize(id: string, projectId: string, input: { viewport?: string | null; width?: number | null; height?: number | null }): Promise<PreviewSessionRecord> {
    const session = await this.getForProject(id, projectId);
    const viewport = resolveViewport(input);
    await this.provider.resize({ providerSessionId: session.providerSessionId, viewport });
    const patch: Partial<PreviewSessionRecord> = { viewport, lastActivityAt: new Date().toISOString() };
    await this.store.update(id, patch);
    return { ...session, ...patch };
  }

  async close(id: string): Promise<void> {
    const session = await this.store.get(id);
    if (!session) return;
    if (session.closedAt) return;
    try {
      await this.provider.close({ providerSessionId: session.providerSessionId });
    } catch {
      // The preview must still be marked closed; provider-side cleanup is retried by worker.
    }
    await this.store.update(id, { browserState: "closed", closedAt: new Date().toISOString() });
  }

  async markFailed(id: string, reason: string): Promise<void> {
    await this.store.update(id, { browserState: "failed", failureReason: reason.slice(0, 300) });
  }

  private async touch(id: string): Promise<void> {
    const now = Date.now();
    await this.store.update(id, { lastActivityAt: new Date(now).toISOString(), expiresAt: new Date(now + this.ttlMs).toISOString() });
  }
}

/** Fail-closed HTTP provider adapter for a real remote-browser streaming service. */
export class RemotePreviewStreamProvider implements PreviewStreamProvider {
  readonly name: string;
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly fetchImpl: typeof fetch = globalThis.fetch) {
    this.name = "remote-browser-stream";
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new AppError("PROVIDER_ERROR", `Preview stream provider returned HTTP ${response.status}.`, 502);
    const text = await response.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  async start(input: { sessionId: string; editorSessionId: string; projectId: string; viewport: PreviewViewport }): Promise<{ providerSessionId: string; streamUrl: string }> {
    const data = await this.request<{ providerSessionId: string; streamUrl: string }>("/preview/sessions", { method: "POST", body: JSON.stringify(input) });
    if (!data.providerSessionId || !data.streamUrl) throw new AppError("PROVIDER_ERROR", "Preview stream provider returned an invalid session.", 502);
    let resolved: URL;
    try {
      resolved = new URL(data.streamUrl, this.baseUrl);
    } catch {
      throw new AppError("PROVIDER_ERROR", "Preview stream provider returned an invalid stream URL.", 502);
    }
    const base = new URL(this.baseUrl);
    if (resolved.origin !== base.origin || (resolved.protocol !== "https:" && resolved.protocol !== "http:")) {
      throw new AppError("OUTPUT_BLOCKED", "Preview stream URL origin does not match the configured provider.", 502);
    }
    return { providerSessionId: data.providerSessionId, streamUrl: resolved.toString() };
  }

  async input(input: { providerSessionId: string; event: PreviewInputEvent }): Promise<void> {
    await this.request(`/preview/sessions/${encodeURIComponent(input.providerSessionId)}/input`, { method: "POST", body: JSON.stringify(input.event) });
  }

  async resize(input: { providerSessionId: string; viewport: PreviewViewport }): Promise<void> {
    await this.request(`/preview/sessions/${encodeURIComponent(input.providerSessionId)}/viewport`, { method: "POST", body: JSON.stringify(input.viewport) });
  }

  async reload(input: { providerSessionId: string }): Promise<void> {
    await this.request(`/preview/sessions/${encodeURIComponent(input.providerSessionId)}/reload`, { method: "POST" });
  }

  async close(input: { providerSessionId: string }): Promise<void> {
    await this.request(`/preview/sessions/${encodeURIComponent(input.providerSessionId)}`, { method: "DELETE" });
  }

  async health(): Promise<{ ok: boolean; detail: string }> {
    try {
      const data = await this.request<{ ok?: boolean; detail?: string }>("/health");
      return { ok: data.ok !== false, detail: data.detail ?? "remote preview stream healthy" };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : "unreachable" };
    }
  }
}

export class InMemoryPreviewStore implements PreviewSessionStore {
  readonly records = new Map<string, PreviewSessionRecord>();
  async insert(record: PreviewSessionRecord): Promise<void> {
    this.records.set(record.id, { ...record });
  }
  async update(id: string, patch: Partial<PreviewSessionRecord>): Promise<void> {
    const existing = this.records.get(id);
    if (existing) this.records.set(id, { ...existing, ...patch });
  }
  async get(id: string): Promise<PreviewSessionRecord | null> {
    return this.records.get(id) ?? null;
  }
}
