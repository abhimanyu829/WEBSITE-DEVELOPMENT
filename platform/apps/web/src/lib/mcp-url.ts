import { env } from "@/lib/env";

export function getMcpPublicUrl(): string {
  return env.mcpPublicUrl;
}
