import { getStore } from "@getlayers/db";
import { refreshProjectManifest } from "@/features/agent/manifest";

export type StudioSectionKey = "pages" | "visual" | "components" | "theme" | "assets" | "database" | "auth" | "api";

export interface StudioSectionData {
  title: string;
  description: string;
  items: Array<{ label: string; detail: string; badge?: string }>;
  notes: string[];
}

function routeFromPageFile(path: string): string | null {
  const appMatch = /^app(?:\/\([^)]*\))*\/(.*\/)?page\.(tsx|ts|jsx|js)$/.exec(path);
  if (appMatch) {
    const segments = (appMatch[1] ?? "").replace(/\/$/, "").split("/").filter(Boolean).filter((segment) => !segment.startsWith("(") && !segment.startsWith("[") || segment.startsWith("["));
    return `/${segments.join("/")}`.replace(/\/$/, "") || "/";
  }
  const pagesMatch = /^pages\/(.*)\.(tsx|ts|jsx|js)$/.exec(path);
  if (pagesMatch) {
    const clean = (pagesMatch[1] ?? "index").replace(/\/index$/, "");
    return clean === "index" ? "/" : `/${clean}`;
  }
  return null;
}

/** Non-sensitive Studio section summaries. Raw file contents and repository paths are never returned. */
export async function getStudioSectionData(orgId: string, projectId: string, section: StudioSectionKey): Promise<StudioSectionData> {
  const store = getStore();
  const files = await store.getProjectFiles(projectId);
  const manifestResult = await refreshProjectManifest({ orgId, projectId, files: files.map((file) => ({ path: file.path, content: file.content })) });
  const manifest = manifestResult.manifest;
  const indexHtml = files.find((file) => file.path === "index.html")?.content ?? "";
  const tokens: Record<string, string> = {};
  for (const key of ["--bg", "--ink", "--accent", "--accent-2", "--radius", "--font-display"]) {
    const match = new RegExp(`${key.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\s*:\\s*([^;]+);`).exec(indexHtml);
    if (match?.[1]) tokens[key] = match[1].trim().slice(0, 60);
  }
  if (section === "pages") {
    const routes = files.map((file) => routeFromPageFile(file.path)).filter((route): route is string => Boolean(route));
    const list = routes.length > 0 ? Array.from(new Set(routes)) : indexHtml ? ["/"] : [];
    return {
      title: "Pages & routes",
      description: "Public page routes discovered from the project structure. No source files or private paths are shown.",
      items: list.map((route) => ({ label: route, detail: route === "/" ? "Home / entry page" : "Application route", badge: "page" })),
      notes: [manifest.hasNextAppDir ? "Next.js App Router detected." : manifest.frontendFramework ? `Frontend framework: ${manifest.frontendFramework}.` : "Static project."],
    };
  }
  if (section === "visual") {
    return {
      title: "Visual structure",
      description: "Design tokens and viewport configuration used by the Studio inspector and isolated preview. Edits go through authorized agent tasks.",
      items: [
        { label: "Desktop", detail: "1440 × 900 remote browser viewport", badge: "viewport" },
        { label: "Tablet", detail: "768 × 1024 remote browser viewport", badge: "viewport" },
        { label: "Mobile", detail: "375 × 812 remote browser viewport", badge: "viewport" },
        ...Object.entries(tokens).map(([key, value]) => ({ label: key, detail: value, badge: "token" })),
      ],
      notes: ["Use the Design inspector in the workspace to queue property changes through a validated changeset."],
    };
  }
  if (section === "components") {
    const components = Array.from(new Set(files.map((file) => /(?:^|\/)components?\/(?:.*\/)?([A-Z][A-Za-z0-9_]+)\.(tsx|jsx)$/.exec(file.path)?.[1]).filter((name): name is string => Boolean(name))));
    return {
      title: "Design components",
      description: "Reusable component names detected in the project. Component source is never exposed here.",
      items: components.length > 0 ? components.map((name) => ({ label: name, detail: "Reusable UI component", badge: "component" })) : [{ label: "No named components yet", detail: "Ask the agent to create a component or section.", badge: "empty" }],
      notes: [`${components.length} component file(s) detected.`],
    };
  }
  if (section === "theme") {
    return {
      title: "Theme settings",
      description: "Theme tokens read from the project's design system. Changes are queued as agent tasks, never silent direct mutations.",
      items: Object.entries(tokens).length > 0 ? Object.entries(tokens).map(([key, value]) => ({ label: key, detail: value, badge: "token" })) : [{ label: "Default theme", detail: "No custom CSS variables detected in index.html.", badge: "token" }],
      notes: [manifest.renderingStrategy !== "unknown" ? `Rendering strategy: ${manifest.renderingStrategy}.` : "Open the workspace Design inspector to change colors, spacing, radius and visibility."],
    };
  }
  if (section === "assets") {
    const assets = files.map((file) => file.path).filter((path) => /^public\//.test(path) || /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp4|webm)$/i.test(path)).map((path) => path.replace(/^public\//, "/"));
    return {
      title: "Assets",
      description: "Public assets served with the project. Private files are excluded by the source access broker.",
      items: assets.length > 0 ? assets.map((path) => ({ label: path, detail: "Public asset", badge: "asset" })) : [{ label: "No public assets", detail: "Static templates may embed inline SVG/CSS assets.", badge: "empty" }],
      notes: ["Executable, secret and environment files are never available as assets."],
    };
  }
  if (section === "database") {
    const migrations = files.map((file) => file.path).filter((path) => /\.sql$/i.test(path) || /^prisma\//.test(path));
    return {
      title: "Database services",
      description: "Detected database technology and migration artifacts. Production databases are never modified directly by validation.",
      items: [
        { label: "Database", detail: manifest.databaseTechnology ?? "None detected", badge: "database" },
        { label: "ORM / migration tool", detail: manifest.orm ?? "Raw SQL / none", badge: "orm" },
        { label: "Schema migrations", detail: migrations.length > 0 ? migrations.join(", ") : "No migrations detected", badge: "migrations" },
      ],
      notes: ["Schema and migration changes are Level 3 or Level 4 and require validation against a test database before approval."],
    };
  }
  if (section === "auth") {
    const authRoutes = files.map((file) => routeFromPageFile(file.path)).filter((route): route is string => Boolean(route && /login|signin|signup|register|auth|profile|dashboard|account/i.test(route)));
    return {
      title: "Authentication services",
      description: "Authentication and authorization capabilities detected in the project manifest.",
      items: [
        { label: "Auth system", detail: manifest.authSystem ?? "None detected", badge: "auth" },
        { label: "Authorization", detail: manifest.authorizationSystem ?? "None detected", badge: "authz" },
        ...authRoutes.map((route) => ({ label: route, detail: "Auth-related route", badge: "route" })),
      ],
      notes: ["Authentication changes are Level 3 and require explicit user approval."],
    };
  }
  const apiRoutes = Array.from(new Set(files.map((file) => routeFromPageFile(file.path)).filter((route): route is string => Boolean(route && route.startsWith("/api")))));
  return {
    title: "API functionality",
    description: "Backend API routes discovered in the project. Response bodies and implementation source are never shown.",
    items: apiRoutes.length > 0 ? apiRoutes.map((route) => ({ label: route, detail: "API endpoint", badge: "api" })) : [{ label: "No API routes yet", detail: "Ask the agent to add an API endpoint.", badge: "empty" }],
    notes: [manifest.apiArchitecture ? `API architecture: ${manifest.apiArchitecture}.` : "No API architecture detected."],
  };
}
