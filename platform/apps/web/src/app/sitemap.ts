import type { MetadataRoute } from "next";
import { env } from "@/lib/env";

const PUBLIC_ROUTES = [
  "",
  "/templates",
  "/tools",
  "/pricing",
  "/docs",
  "/mcp",
  "/figma",
  "/programs/affiliate",
  "/contact",
  "/cookies-policy",
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = env.appUrl.replace(/\/$/, "");
  return PUBLIC_ROUTES.filter((route) => !route.startsWith("/admin")).map((route) => ({
    url: `${base}${route || "/"}`,
    changeFrequency: "weekly",
    priority: route === "" ? 1 : 0.6,
  }));
}
