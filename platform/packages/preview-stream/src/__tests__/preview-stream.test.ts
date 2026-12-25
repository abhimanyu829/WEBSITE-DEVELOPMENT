import { describe, expect, it } from "vitest";
import { AppError } from "@getlayers/shared";
import {
  InMemoryPreviewStore,
  PreviewSessionManager,
  hashTicket,
  resolveViewport,
  validatePreviewInput,
  type PreviewInputEvent,
  type PreviewStreamProvider,
} from "../index";

class FakePreviewProvider implements PreviewStreamProvider {
  readonly name = "fake-preview-provider";
  inputs: Array<{ providerSessionId: string; event: PreviewInputEvent }> = [];
  resizes: string[] = [];
  reloads: string[] = [];
  closed: string[] = [];
  async start(): Promise<{ providerSessionId: string; streamUrl: string }> {
    return { providerSessionId: "provider-session-1", streamUrl: "wss://stream.internal/opaque" };
  }
  async input(input: { providerSessionId: string; event: PreviewInputEvent }): Promise<void> {
    this.inputs.push(input);
  }
  async resize(input: { providerSessionId: string; viewport: { name: string } }): Promise<void> {
    this.resizes.push(input.viewport.name);
  }
  async reload(input: { providerSessionId: string }): Promise<void> {
    this.reloads.push(input.providerSessionId);
  }
  async close(input: { providerSessionId: string }): Promise<void> {
    this.closed.push(input.providerSessionId);
  }
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ${code}`);
}

describe("isolated preview stream", () => {
  it("creates an opaque session with a hashed, session-bound ticket", async () => {
    const provider = new FakePreviewProvider();
    const store = new InMemoryPreviewStore();
    const manager = new PreviewSessionManager(provider, store, { ttlSeconds: 300 });
    const { session, ticket } = await manager.create({ id: "preview-1", editorSessionId: "editor-1", projectId: "project-1", viewport: "mobile" });
    expect(session.browserState).toBe("running");
    expect(session.streamTokenHash).toBe(hashTicket(ticket));
    expect(session.streamUrl).toContain("ticket=");
    expect(session.viewport).toEqual({ name: "mobile", width: 375, height: 812 });
    const validated = await manager.validateStreamTicket({ sessionId: "preview-1", projectId: "project-1", ticket });
    expect(validated.id).toBe("preview-1");
    await expectCode(manager.validateStreamTicket({ sessionId: "preview-1", projectId: "other-project", ticket }), "NOT_FOUND");
    await expectCode(manager.validateStreamTicket({ sessionId: "preview-1", projectId: "project-1", ticket: "wrong" }), "FORBIDDEN");
    await expectCode(manager.validateStreamTicket({ sessionId: "preview-1", projectId: "project-1", ticket: null }), "UNAUTHENTICATED");
  });

  it("validates input events, handles resize/reload and closes", async () => {
    const provider = new FakePreviewProvider();
    const manager = new PreviewSessionManager(provider, new InMemoryPreviewStore());
    await manager.create({ id: "preview-2", editorSessionId: "editor-1", projectId: "project-1" });
    await manager.relayInput("preview-2", "project-1", { type: "click", x: 10, y: 20 });
    expect(provider.inputs[0]?.event).toEqual({ type: "click", x: 10, y: 20 });
    await expectCode(manager.relayInput("preview-2", "project-1", { type: "exec", code: "rm -rf /" }), "VALIDATION_ERROR");
    await expectCode(manager.relayInput("preview-2", "project-1", { type: "click", x: -5, y: 0 }), "VALIDATION_ERROR");
    const resized = await manager.resize("preview-2", "project-1", { width: 1024, height: 768 });
    expect(resized.viewport).toEqual({ name: "custom", width: 1024, height: 768 });
    expect(provider.resizes).toEqual(["custom"]);
    await manager.refresh("preview-2", "project-1");
    expect(provider.reloads).toEqual(["provider-session-1"]);
    await manager.close("preview-2");
    expect(provider.closed).toEqual(["provider-session-1"]);
    await expectCode(manager.getForProject("preview-2", "project-1"), "SESSION_TERMINATED");
    await manager.close("preview-2");
    expect(provider.closed).toHaveLength(1);
  });

  it("expires tickets and clamps viewport dimensions", async () => {
    const provider = new FakePreviewProvider();
    const store = new InMemoryPreviewStore();
    const manager = new PreviewSessionManager(provider, store, { ttlSeconds: 60 });
    const { session, ticket } = await manager.create({ id: "preview-3", editorSessionId: "editor-1", projectId: "project-1" });
    await store.update(session.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    await expectCode(manager.validateStreamTicket({ sessionId: "preview-3", projectId: "project-1", ticket }), "SESSION_TERMINATED");
    expect(provider.closed).toEqual(["provider-session-1"]);
    expect(resolveViewport({ width: 10, height: 99999 })).toEqual({ name: "custom", width: 200, height: 4000 });
    expect(validatePreviewInput({ type: "text", text: "hello" })).toEqual({ type: "text", text: "hello" });
  });
});
