import { z } from "zod";

export const OrgIdSchema = z.string().uuid().brand<"OrgId">();
export const UserIdSchema = z.string().uuid().brand<"UserId">();
export const ProjectIdSchema = z.string().uuid().brand<"ProjectId">();
export const SlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens.");

export type OrgId = z.infer<typeof OrgIdSchema>;
export type UserId = z.infer<typeof UserIdSchema>;
export type ProjectId = z.infer<typeof ProjectIdSchema>;
export type Slug = z.infer<typeof SlugSchema>;

export interface PaginationParams {
  limit: number;
  cursor?: string | undefined;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export const DEFAULT_PAGE_SIZE = 24;
export const MAX_PAGE_SIZE = 100;

/**
 * Feature flag names. Keys match the `feature_flags.key` column in Postgres.
 */
export enum PlatformFeatureFlag {
  DEPLOYMENTS = "deployments",
  MCP = "mcp",
  PREMIUM_MODELS = "premium_models",
  MAINTENANCE_MODE = "maintenance_mode",
  SELF_SERVE_SIGNUP = "self_serve_signup",
}

export type PlatformFeatureFlagKey = `${PlatformFeatureFlag}`;
