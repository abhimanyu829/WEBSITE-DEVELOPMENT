import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readEnv } from "@getlayers/shared/env";

function requireServerContext(context: string): void {
  if (typeof window !== "undefined") throw new Error(`${context} is server-only and must never be imported in a browser bundle.`);
}

function supabaseUrl(): string {
  const url = readEnv("SUPABASE_URL") ?? readEnv("NEXT_PUBLIC_SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is not configured.");
  return url;
}

/**
 * Service-role client. Bypasses RLS and must only be used in trusted server
 * code that already scopes every query by an org_id derived from auth.
 * Restricted to server bundles: importing this from client code throws.
 */
export function createServerClient(): SupabaseClient {
  requireServerContext("createServerClient");
  const key = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
  return createClient(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-application-name": "getlayers-server" } },
  });
}

/**
 * RLS-bound client carrying the caller's Clerk-issued Supabase JWT.
 * Use this for Storage signed URLs and any Data API access where RLS should
 * enforce tenant isolation (never the service-role client).
 */
export function createPublicClient(accessToken: string): SupabaseClient {
  requireServerContext("createPublicClient");
  if (!accessToken) throw new Error("A Clerk access token is required for the user-scoped Supabase client.");
  const anonKey = readEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY") ?? readEnv("SUPABASE_ANON_KEY");
  if (!anonKey) throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is not configured.");
  return createClient(supabaseUrl(), anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${accessToken}`, "x-application-name": "getlayers-rls-client" } },
  });
}
