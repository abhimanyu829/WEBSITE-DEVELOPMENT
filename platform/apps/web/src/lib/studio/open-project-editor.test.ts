import { describe, expect, it, vi } from "vitest";
import { GATE2_LAUNCH_ENDPOINT, openProjectWithGate2Fallback } from "./open-project-editor";

describe("openProjectWithGate2Fallback", () => {
  it("redirects to Gate 2 editorUrl when launch succeeds", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { editorUrl: "https://editor.abhibhideveloper.tech/api/auth/handoff?t=tok" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;
    const redirectImpl = vi.fn();
    const fallbackNavigate = vi.fn();

    const result = await openProjectWithGate2Fallback("proj-1", fallbackNavigate, {
      fetchImpl,
      redirectImpl,
    });

    expect(result).toBe("gate2");
    expect(fetchImpl).toHaveBeenCalledWith(GATE2_LAUNCH_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-1" }),
    });
    expect(redirectImpl).toHaveBeenCalledWith("https://editor.abhibhideveloper.tech/api/auth/handoff?t=tok");
    expect(fallbackNavigate).not.toHaveBeenCalled();
  });

  it("falls back to /studio/:projectId on non-2xx response", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "PLAN_NOT_ELIGIBLE" } }), { status: 403 }),
    ) as unknown as typeof fetch;
    const redirectImpl = vi.fn();
    const fallbackNavigate = vi.fn();

    const result = await openProjectWithGate2Fallback("proj-2", fallbackNavigate, {
      fetchImpl,
      redirectImpl,
    });

    expect(result).toBe("fallback");
    expect(redirectImpl).not.toHaveBeenCalled();
    expect(fallbackNavigate).toHaveBeenCalledWith("/studio/proj-2");
  });

  it("falls back to /studio/:projectId when editorUrl is missing", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: {} }), { status: 200 }),
    ) as unknown as typeof fetch;
    const redirectImpl = vi.fn();
    const fallbackNavigate = vi.fn();

    const result = await openProjectWithGate2Fallback("proj-3", fallbackNavigate, {
      fetchImpl,
      redirectImpl,
    });

    expect(result).toBe("fallback");
    expect(redirectImpl).not.toHaveBeenCalled();
    expect(fallbackNavigate).toHaveBeenCalledWith("/studio/proj-3");
  });

  it("falls back to /studio/:projectId on network error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline")) as unknown as typeof fetch;
    const redirectImpl = vi.fn();
    const fallbackNavigate = vi.fn();

    const result = await openProjectWithGate2Fallback("proj-4", fallbackNavigate, {
      fetchImpl,
      redirectImpl,
    });

    expect(result).toBe("fallback");
    expect(redirectImpl).not.toHaveBeenCalled();
    expect(fallbackNavigate).toHaveBeenCalledWith("/studio/proj-4");
  });
});

