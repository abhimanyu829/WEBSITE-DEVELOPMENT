import { randomUUID } from "node:crypto";

const encoder = new TextEncoder();
const headers = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" };
const runs = new Map<string, EventReplay>();

/** Local, bounded replay. A missing cursor must never start a second edit. */
export class EventReplay {
  private frames: { id: string; bytes: Uint8Array }[] = [];
  private size = 0;
  private closed = false;
  private listeners = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private readonly key = randomUUID();

  constructor(private readonly owner: string) {
    if (runs.size >= 64) runs.delete(runs.keys().next().value!);
    runs.set(this.key, this);
    setTimeout(() => runs.delete(this.key), 600_000).unref();
  }

  publish(id: string, frame: string) {
    const bytes = encoder.encode(`id: ${id}\n${frame}`);
    this.frames.push({ id, bytes });
    this.size += bytes.byteLength;
    while (this.frames.length > 512 || this.size > 1_048_576) this.size -= this.frames.shift()!.bytes.byteLength;
    for (const listener of this.listeners) listener.enqueue(bytes);
    return bytes;
  }

  finish() {
    this.closed = true;
    for (const listener of this.listeners) listener.close();
    this.listeners.clear();
  }

  static resume(owner: string, cursor: string) {
    for (const run of runs.values()) {
      if (run.owner !== owner) continue;
      const index = run.frames.findIndex(frame => frame.id === cursor);
      if (index < 0) continue;
      let listener: ReadableStreamDefaultController<Uint8Array>;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          listener = controller;
          for (const frame of run.frames.slice(index + 1)) controller.enqueue(frame.bytes);
          if (run.closed) controller.close(); else run.listeners.add(controller);
        },
        cancel() { run.listeners.delete(listener); },
      }), { headers });
    }
    return Response.json({ error: { message: "Replay unavailable. Reload the project to check edit status." } }, { status: 409 });
  }
}