import type { z } from "zod";
import { getStore } from "@getlayers/db";
import { validateStaticArtifact } from "@getlayers/sandbox";
import { AppError, templateCreateSchema, type TemplateRow } from "@getlayers/shared";
import type { AuthContext } from "@getlayers/shared";
import { extractZipTemplate, ingestGitHubRepo } from "./archive";
import { indexTemplateInStudioEngine } from "@/features/studio/engine-client";

/**
 * Ingests a template from raw HTML, a ZIP archive or a public GitHub repo,
 * validates it in the sandbox verifier and only then stores it. Build status is
 * `passed` only when verification succeeds; nothing unverified becomes publishable.
 */
export async function createVerifiedTemplate(input: z.input<typeof templateCreateSchema>, auth: AuthContext): Promise<{ template: TemplateRow; log: string }> {
  const parsed = templateCreateSchema.parse(input);
  let sourceHtml = parsed.source_html ?? "";
  let ingestedFiles: { path: string; content: string }[] = parsed.files ?? [];
  let sourceKind: "html" | "zip" | "git" = "html";

  if (parsed.source_zip_base64) {
    const ingested = extractZipTemplate(parsed.source_zip_base64);
    sourceHtml = ingested.indexHtml;
    ingestedFiles = ingested.files.filter((file) => file.path !== "index.html");
    sourceKind = "zip";
  } else if (parsed.source_git_url) {
    const ingested = await ingestGitHubRepo(parsed.source_git_url);
    sourceHtml = ingested.indexHtml;
    ingestedFiles = ingested.files.filter((file) => file.path !== "index.html");
    sourceKind = "git";
  }
  if (!sourceHtml || sourceHtml.length < 120) throw new AppError("VALIDATION_ERROR", "Template source must contain at least 120 characters of HTML.", 400);

  const extraFiles = ingestedFiles.filter((f) => f.path !== "index.html");
  const build = validateStaticArtifact([{ path: "index.html", content: sourceHtml }, ...extraFiles]);
  if (!build.ok) {
    throw new AppError("BUILD_FAILED", `Template verification failed: ${build.issues.join(" ")}`, 422, { log: build.log, issues: build.issues });
  }
  const store = getStore();
  const { template } = await store.createTemplate(
    {
      title: parsed.title,
      ...(parsed.slug !== undefined ? { slug: parsed.slug } : {}),
      description: parsed.description,
      category: parsed.category ?? "Agency / Studio",
      framework: parsed.framework ?? "HTML + Next.js",
      tier: parsed.tier ?? "free",
      thumbnail_url: parsed.thumbnail_url || null,
      prompt_text: parsed.prompt_text || `Create a cinematic website called ${parsed.title}.`,
      tags: parsed.tags ?? [],
      source_html: sourceHtml,
      files: extraFiles,
      is_published: parsed.is_published ?? false,
      is_featured: parsed.is_featured ?? false,
      build_status: "passed",
      build_log: `${build.log}\n[ingest] source=${sourceKind} files=${extraFiles.length + 1}`,
      org_id: null,
    },
    auth.userId,
  );
  await indexTemplateInStudioEngine({ templateId: template.id, version: template.version ?? 1, files: [{ path: "index.html", content: sourceHtml }, ...extraFiles] }).catch(() => false);
  if (parsed.is_published) {
    await store.writeAudit({
      org_id: null,
      actor_user_id: auth.userId,
      action: "template.published",
      resource_type: "template",
      resource_id: template.id,
      metadata: { slug: template.slug, title: template.title, source: `admin_${sourceKind}` },
    });
  }
  return { template, log: build.log };
}

export async function reverifyTemplate(templateId: string, auth: AuthContext): Promise<TemplateRow> {
  const store = getStore();
  const template = await store.getTemplate(templateId);
  if (!template) throw new AppError("NOT_FOUND", "Template not found.", 404);
  const files = await store.getTemplateFiles(templateId);
  const build = validateStaticArtifact(files.map((f) => ({ path: f.path, content: f.content })));
  const updated = await store.updateTemplate(templateId, {
    build_status: build.ok ? "passed" : "failed",
    build_log: build.log,
    ...(build.ok ? {} : { is_published: false }),
  });
  if (build.ok) {
    await indexTemplateInStudioEngine({ templateId: updated.id, version: updated.version ?? 1, files: files.map((f) => ({ path: f.path, content: f.content })) }).catch(() => false);
  }
  await store.writeAudit({
    org_id: null,
    actor_user_id: auth.userId,
    action: "template.reverified",
    resource_type: "template",
    resource_id: templateId,
    metadata: { ok: build.ok, issues: build.issues },
  });
  return updated;
}
