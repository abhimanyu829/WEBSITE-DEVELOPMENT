import { expect, test } from "@playwright/test";

test.describe("Phases 25-35 Studio and Security Operations surfaces", () => {
  test("Studio workspace and additive pages render without embedding project source", async ({ page }) => {
    await page.goto("/studio");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Full-stack AI workspace");
    const openStudio = page.getByRole("link", { name: "Open Studio" }).first();
    await expect(openStudio).toBeVisible();
    await openStudio.click();
    await page.waitForURL(/\/studio\/editor\/[^/]+$/);
    const baseUrl = new URL(page.url()).pathname;
    await expect(page.getByRole("heading", { name: "Describe your change" })).toBeVisible();
    await expect(page.getByText(/Remote preview streaming is not configured/i)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Project operations" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Agent terminal" })).toBeVisible();
    // The rendered Studio workspace never includes raw project source.
    const workspaceHtml = await page.content();
    expect(workspaceHtml).not.toContain("<!doctype html><html");

    const subpages: Array<[string, string]> = [
      [`${baseUrl}/pages`, "Pages & routes"],
      [`${baseUrl}/visual`, "Visual structure"],
      [`${baseUrl}/components`, "Design components"],
      [`${baseUrl}/theme`, "Theme settings"],
      [`${baseUrl}/assets`, "Assets"],
      [`${baseUrl}/database`, "Database services"],
      [`${baseUrl}/auth`, "Authentication services"],
      [`${baseUrl}/api/functionality`, "API functionality"],
      [`${baseUrl}/preview`, "Full-screen isolated preview"],
      [`${baseUrl}/changes`, "Pending & recent changesets"],
      [`${baseUrl}/history`, "Revision history"],
      [`${baseUrl}/integrations`, "Connectors, MCP & skills"],
      [`${baseUrl}/security`, "Session security"],
      [`${baseUrl}/settings`, "Build configuration"],
      [`${baseUrl}/deployments`, "Deployments"],
    ];
    for (const [path, text] of subpages) {
      await page.goto(path);
      await expect(page.getByText(text).first()).toBeVisible();
    }
  });

  test("agent API workflow auto-commits a safe change, hides source and kill switch terminates under 5 seconds", async ({ request }) => {
    const projectsRes = await request.get("/api/projects");
    expect(projectsRes.status()).toBe(200);
    const projects = (await projectsRes.json()).data.projects as Array<{ id: string }>;
    expect(projects.length).toBeGreaterThan(0);
    const projectId = projects[0]!.id;

    const sessionRes = await request.post("/api/editor/sessions", { data: { projectId } });
    expect(sessionRes.status()).toBe(201);
    const session = (await sessionRes.json()).data.session as { id: string; status: string; workspaceId: string };
    expect(session.status).toBe("ACTIVE");

    const taskRes = await request.post("/api/editor/agent/tasks", {
      data: { sessionId: session.id, prompt: "Add a REST endpoint at /api/health that returns { status: 'ok' }" },
    });
    expect(taskRes.status()).toBe(201);
    const taskBody = (await taskRes.json()).data.task as { id: string; state: string; summary: string; changeset?: { id: string; changesetStatus: string } };
    expect(taskBody.state).toBe("COMPLETED");
    expect(taskBody.summary).toContain("/api/health");
    const taskJson = JSON.stringify(taskBody);
    expect(taskJson).not.toContain("NextResponse");
    expect(taskJson).not.toContain("import {");

    const changesetsRes = await request.get(`/api/editor/changesets?projectId=${encodeURIComponent(projectId)}`);
    expect(changesetsRes.status()).toBe(200);
    const changesetsJson = await changesetsRes.text();
    expect(changesetsJson).not.toContain("NextResponse");
    expect(changesetsJson).not.toContain("export async function");

    const started = Date.now();
    const terminateRes = await request.post(`/api/admin/security/sessions/${session.id}/terminate`, { data: { reason: "E2E kill switch verification" } });
    const elapsed = Date.now() - started;
    expect(terminateRes.status()).toBe(200);
    const terminated = (await terminateRes.json()).data as { result: { complete: boolean; slaMet: boolean; durationMs: number } };
    expect(terminated.result.complete).toBe(true);
    expect(terminated.result.slaMet).toBe(true);
    expect(terminated.result.durationMs).toBeLessThanOrEqual(5000);
    expect(elapsed).toBeLessThan(5000);

    const statusRes = await request.get(`/api/editor/sessions/${session.id}/status`);
    expect(statusRes.status()).toBe(200);
    expect((await statusRes.json()).data.session.status).toBe("TERMINATED");
  });

  test("Security Operations Centre and agent governance admin pages render", async ({ page }) => {
    const pages: Array<[string, string]> = [
      ["/admin/security", "Security operations centre"],
      ["/admin/security/live-sessions", "Live sessions & agent monitoring"],
      ["/admin/security/agent-sessions", "Agent sessions"],
      ["/admin/security/terminal", "Terminal security inspector"],
      ["/admin/security/command-events", "Command events"],
      ["/admin/security/threat-detection", "Threat detection"],
      ["/admin/security/alerts", "Security alerts & red alert outbox"],
      ["/admin/security/incidents", "Security incidents"],
      ["/admin/security/blocked-operations", "Blocked operations"],
      ["/admin/security/revocations", "Session revocations"],
      ["/admin/security/policies", "Security policies"],
      ["/admin/security/models", "Agent models & privacy"],
      ["/admin/security/tools", "Tool & capability governance"],
      ["/admin/security/connectors", "Connector security"],
      ["/admin/security/audit", "Security audit log"],
      ["/admin/security/settings", "Security policy settings"],
      ["/admin/agents/terminal-policies", "Terminal command policies"],
      ["/admin/agents/network-policies", "Network egress policies"],
      ["/admin/agents/skills", "Agent skills"],
      ["/admin/models/routing", "Agent model routing & privacy"],
    ];
    for (const [path, heading] of pages) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
    }
    await page.goto("/admin/approvals");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Approvals");
    await expect(page.getByRole("heading", { name: /Level 4 changeset approvals/i })).toBeVisible();
    await page.goto("/admin/security/alerts");
    await expect(page.getByText("CRITICAL SECURITY ALERT — AI DEVELOPMENT RUNTIME").first()).toBeVisible();
  });
});
