import { z } from "zod";

export const SANDBOX_COMMAND_ALLOWLIST = [
  "npm ci",
  "npm install",
  "npm run build",
  "npm run dev",
  "npm run lint",
  "npm run test",
  "npm run typecheck",
  "pnpm install",
  "pnpm build",
  "pnpm dev",
  "yarn install",
  "yarn build",
  "yarn dev",
] as const;

export const aiToolDefinitions = [
  {
    name: "list_files",
    description: "List the project file tree (paths, versions, byte sizes).",
    inputSchema: z.object({ projectId: z.string().min(1) }),
  },
  {
    name: "read_file",
    description: "Read one project file before editing it.",
    inputSchema: z.object({ projectId: z.string().min(1), path: z.string().min(1).max(240) }),
  },
  {
    name: "create_file",
    description: "Create a new project file at a safe project-relative path.",
    inputSchema: z.object({ path: z.string().min(1).max(240), content: z.string().max(1_500_000), summary: z.string().max(300).optional() }),
  },
  {
    name: "update_file",
    description: "Replace the full contents of an existing project file.",
    inputSchema: z.object({ path: z.string().min(1).max(240), content: z.string().max(1_500_000), summary: z.string().max(300).optional() }),
  },
  {
    name: "delete_file",
    description: "Delete a non-entry project file (index.html cannot be deleted).",
    inputSchema: z.object({ path: z.string().min(1).max(240), summary: z.string().max(300).optional() }),
  },
  {
    name: "apply_patch",
    description: "Apply a focused search/replace patch to an existing file. Preferred over rewriting whole files.",
    inputSchema: z.object({ path: z.string().min(1).max(240), search: z.string().min(1).max(20_000), replace: z.string().max(200_000), summary: z.string().max(300).optional() }),
  },
  {
    name: "run_command_in_sandbox",
    description: "Run an allowlisted package-manager command inside the isolated sandbox only.",
    inputSchema: z.object({ projectId: z.string().min(1), command: z.string().max(500) }),
  },
  {
    name: "get_preview_url",
    description: "Mint a short-lived signed preview URL for the current project files.",
    inputSchema: z.object({ projectId: z.string().min(1) }),
  },
] as const;

export const aiEditPlanSchemaV2 = z.object({
  message: z.string().min(1).max(4000),
  operations: z
    .array(
      z.discriminatedUnion("op", [
        z.object({ op: z.literal("create_file"), path: z.string().min(1).max(240), content: z.string().max(1_500_000), summary: z.string().max(300).optional() }),
        z.object({ op: z.literal("update_file"), path: z.string().min(1).max(240), content: z.string().max(1_500_000), summary: z.string().max(300).optional() }),
        z.object({ op: z.literal("delete_file"), path: z.string().min(1).max(240), summary: z.string().max(300).optional() }),
        z.object({ op: z.literal("replace_in_file"), path: z.string().min(1).max(240), search: z.string().min(1).max(20_000), replace: z.string().max(200_000), summary: z.string().max(300).optional() }),
      ]),
    )
    .max(12),
});

export type AiToolName = (typeof aiToolDefinitions)[number]["name"];
