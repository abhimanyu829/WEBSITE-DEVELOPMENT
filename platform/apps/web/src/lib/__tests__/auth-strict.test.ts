import { describe, expect, it } from "vitest";
import { isProtectedAuthPath, sanitizeRedirectPath } from "../safe-redirect";
import { SOCIAL_AUTH_PROVIDERS } from "../auth-providers";
import { isClerkConfigured, requireStrictAuthContext } from "../auth";

describe("Google/GitHub auth panel and strict dashboard protection", () => {
  it("exposes Google and GitHub OAuth providers for both sign-in and sign-up", () => {
    expect(SOCIAL_AUTH_PROVIDERS.map((provider) => provider.id)).toEqual(["google", "github"]);
    expect(SOCIAL_AUTH_PROVIDERS.map((provider) => provider.strategy)).toEqual(["oauth_google", "oauth_github"]);
    expect(SOCIAL_AUTH_PROVIDERS.every((provider) => provider.label.startsWith("Continue with"))).toBe(true);
  });

  it("protects dashboard, admin, studio, projects and onboarding paths only", () => {
    for (const path of ["/dashboard", "/dashboard/credits", "/admin", "/admin/security", "/studio", "/studio/editor/abc", "/projects/abc/edit", "/onboarding/organization"]) {
      expect(isProtectedAuthPath(path)).toBe(true);
    }
    for (const path of ["/", "/templates", "/pricing", "/sign-in", "/sign-up", "/sso-callback", "/status", "/sites/abc", "/docs"]) {
      expect(isProtectedAuthPath(path)).toBe(false);
    }
  });

  it("sanitizes redirect targets to internal non-auth paths only", () => {
    expect(sanitizeRedirectPath("/dashboard/credits")).toBe("/dashboard/credits");
    expect(sanitizeRedirectPath("/studio/editor/abc?x=1")).toBe("/studio/editor/abc?x=1");
    expect(sanitizeRedirectPath("//evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("https://evil.example.com")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/\\evil")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/sign-in")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/sign-up?redirect_url=/x")).toBe("/dashboard");
    expect(sanitizeRedirectPath("/sso-callback")).toBe("/dashboard");
    expect(sanitizeRedirectPath(undefined)).toBe("/dashboard");
  });

  it("never grants a demo session to protected layouts when Clerk is not configured", async () => {
    if (isClerkConfigured()) return;
    await expect(requireStrictAuthContext()).rejects.toMatchObject({ code: "UNAUTHENTICATED", status: 401 });
  });

  it("proxy redirects unauthenticated protected page requests to sign-in and keeps public pages open", async () => {
    if (isClerkConfigured()) return;
    const { NextRequest } = await import("next/server");
    const { default: proxy } = await import("@/proxy");
    const protectedRequest = new NextRequest("http://localhost:3000/dashboard/credits?tab=all");
    const protectedResponse = await proxy(protectedRequest, {} as never);
    expect(protectedResponse.status).toBe(307);
    const location = protectedResponse.headers.get("location") ?? "";
    const parsed = new URL(location);
    expect(parsed.pathname).toBe("/sign-in");
    expect(parsed.searchParams.get("redirect_url")).toBe("/dashboard/credits?tab=all");
    expect(protectedResponse.headers.get("x-request-id")).toBeTruthy();

    for (const path of ["/studio/editor/p1", "/projects/demo/edit", "/onboarding/organization"]) {
      const response = await proxy(new NextRequest(`http://localhost:3000${path}`), {} as never);
      expect(response.status).toBe(307);
      expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/sign-in");
    }

    for (const path of ["/admin", "/admin/security", "/api/admin/users"]) {
      const response = await proxy(new NextRequest(`http://localhost:3000${path}`), {} as never);
      expect(response.headers.get("x-middleware-rewrite") ?? "").toContain("/404");
      expect(response.headers.get("location")).toBeNull();
    }

    const publicResponse = await proxy(new NextRequest("http://localhost:3000/templates"), {} as never);
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers.get("x-request-id")).toBeTruthy();
  });
});
