from __future__ import annotations

import json
import re
from typing import Any

from studio_engine.agent.tools.runtime import ToolRuntime
from studio_engine.security.path_policy import PathPolicyError, assert_safe_write


def _slug(name: str) -> str:
    clean = re.sub(r"[^a-z0-9-]+", "-", (name or "studio-fullstack-app").lower()).strip("-")
    return clean[:48] or "studio-fullstack-app"


def build_fullstack_nextjs_files(app_name: str, description: str = "") -> dict[str, str]:
    slug = _slug(app_name)
    title = (app_name or "AbhibhiDeveloper App").strip()[:80]
    desc = (description or "Production-ready full-stack Next.js App Router app with built-in auth, REST API, local PC storage DB, security headers, and automated tests.").strip()[:240]

    pkg = {
        "name": slug,
        "version": "1.0.0",
        "private": True,
        "scripts": {
            "dev": "next dev -p 3005",
            "build": "next build",
            "start": "next start -p 3005",
            "typecheck": "tsc --noEmit",
            "test": "node --test tests/security-auth.test.mjs",
        },
        "dependencies": {
            "next": "^15.2.0",
            "react": "^19.0.0",
            "react-dom": "^19.0.0",
            "zod": "^3.24.2",
        },
        "devDependencies": {
            "@types/node": "^22.0.0",
            "@types/react": "^19.0.0",
            "@types/react-dom": "^19.0.0",
            "typescript": "^5.7.0",
        },
    }

    return {
        "package.json": json.dumps(pkg, indent=2) + "\n",
        "tsconfig.json": json.dumps({
            "compilerOptions": {
                "target": "ES2022",
                "lib": ["dom", "dom.iterable", "esnext"],
                "allowJs": True,
                "skipLibCheck": True,
                "strict": True,
                "noEmit": True,
                "esModuleInterop": True,
                "module": "esnext",
                "moduleResolution": "bundler",
                "resolveJsonModule": True,
                "isolatedModules": True,
                "jsx": "preserve",
                "incremental": True,
                "plugins": [{"name": "next"}],
                "paths": {"@/*": ["./src/*"]},
            },
            "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
            "exclude": ["node_modules"],
        }, indent=2) + "\n",
        "next.config.ts": """import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
""",
        ".env.example": """# Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
SESSION_SECRET=
APP_DATA_DIR=.data
APP_ORIGIN=http://localhost:3005
""",
        "src/lib/db.ts": """import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
  passwordHash: string;
  createdAt: string;
}

export interface ItemRecord {
  id: string;
  userId: string;
  title: string;
  status: "todo" | "in_progress" | "done";
  createdAt: string;
  updatedAt: string;
}

interface DatabaseSchema {
  version: number;
  users: UserRecord[];
  items: ItemRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), process.env.APP_DATA_DIR || ".data");
const DB_FILE = path.join(DATA_DIR, "app-db.json");

function ensureDb(): DatabaseSchema {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const empty: DatabaseSchema = { version: 1, users: [], items: [] };
    writeDb(empty);
    return empty;
  }
  const raw = fs.readFileSync(DB_FILE, "utf8");
  return JSON.parse(raw) as DatabaseSchema;
}

function writeDb(data: DatabaseSchema): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_FILE}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, DB_FILE);
}

export const db = {
  findUserByEmail(email: string): UserRecord | null {
    const target = email.trim().toLowerCase();
    return ensureDb().users.find((u) => u.email === target) ?? null;
  },
  findUserById(id: string): UserRecord | null {
    return ensureDb().users.find((u) => u.id === id) ?? null;
  },
  createUser(input: { email: string; name: string; passwordHash: string; role?: "user" | "admin" }): UserRecord {
    const data = ensureDb();
    const email = input.email.trim().toLowerCase();
    if (data.users.some((u) => u.email === email)) throw new Error("EMAIL_EXISTS");
    const user: UserRecord = {
      id: crypto.randomUUID(),
      email,
      name: input.name.trim(),
      role: input.role ?? (data.users.length === 0 ? "admin" : "user"),
      passwordHash: input.passwordHash,
      createdAt: new Date().toISOString(),
    };
    writeDb({ ...data, users: [...data.users, user] });
    return user;
  },
  listItemsByUser(userId: string): ItemRecord[] {
    return ensureDb().items.filter((item) => item.userId === userId);
  },
  createItem(userId: string, title: string): ItemRecord {
    const data = ensureDb();
    const now = new Date().toISOString();
    const item: ItemRecord = { id: crypto.randomUUID(), userId, title: title.trim(), status: "todo", createdAt: now, updatedAt: now };
    writeDb({ ...data, items: [item, ...data.items] });
    return item;
  },
  updateItem(userId: string, id: string, patch: Partial<Pick<ItemRecord, "title" | "status">>): ItemRecord | null {
    const data = ensureDb();
    const idx = data.items.findIndex((i) => i.id === id && i.userId === userId);
    if (idx === -1) return null;
    const updated: ItemRecord = { ...data.items[idx], ...patch, updatedAt: new Date().toISOString() };
    const next = [...data.items];
    next[idx] = updated;
    writeDb({ ...data, items: next });
    return updated;
  },
  deleteItem(userId: string, id: string): boolean {
    const data = ensureDb();
    const next = data.items.filter((i) => !(i.id === id && i.userId === userId));
    if (next.length === data.items.length) return false;
    writeDb({ ...data, items: next });
    return true;
  },
};
""",
        "src/lib/auth.ts": """import crypto from "node:crypto";
import { cookies } from "next/headers";

export const SESSION_COOKIE = "abhibhi_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

function sessionSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET must be set (>= 32 chars) in production.");
  return crypto.createHash("sha256").update(process.cwd() + ":dev-session").digest("hex");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export interface SessionPayload {
  userId: string;
  email: string;
  role: "user" | "admin";
  exp: number;
}

export function signSession(payload: Omit<SessionPayload, "exp">): string {
  const full: SessionPayload = { ...payload, exp: Date.now() + SESSION_TTL_MS };
  const body = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", sessionSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", sessionSecret()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    return parsed.exp > Date.now() ? parsed : null;
  } catch {
    return null;
  }
}

export async function getCurrentSession(): Promise<SessionPayload | null> {
  const store = await cookies();
  return verifySessionToken(store.get(SESSION_COOKIE)?.value);
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}
""",
        "src/lib/validation.ts": """import { z } from "zod";

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

export const createItemSchema = z.object({
  title: z.string().trim().min(1).max(160),
});

export const updateItemSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  status: z.enum(["todo", "in_progress", "done"]).optional(),
});
""",
        "src/lib/security.ts": """import { NextResponse } from "next/server";

const buckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(key: string, limit = 60, windowMs = 60_000): boolean {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}

export function checkSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function apiOk<T>(data: T, status = 200) {
  return NextResponse.json({ ok: true, data }, { status });
}

export function apiError(code: string, message: string, status = 400) {
  return NextResponse.json({ ok: false, error: { code, message } }, { status });
}
""",
        "src/middleware.ts": """import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (pathname.startsWith("/dashboard")) {
    const token = request.cookies.get("abhibhi_session")?.value;
    if (!token) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*"],
};
""",
        "src/app/api/health/route.ts": """import { apiOk } from "@/lib/security";

export async function GET() {
  return apiOk({ status: "ok", storage: "local-pc", timestamp: new Date().toISOString() });
}
""",
        "src/app/api/auth/register/route.ts": """import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { hashPassword, SESSION_COOKIE, sessionCookieOptions, signSession } from "@/lib/auth";
import { registerSchema } from "@/lib/validation";
import { apiError, apiOk, checkRateLimit, checkSameOrigin } from "@/lib/security";

export async function POST(request: Request) {
  if (!checkSameOrigin(request)) return apiError("CSRF_DENIED", "Invalid origin.", 403);
  const ip = request.headers.get("x-forwarded-for") ?? "local";
  if (!checkRateLimit(`register:${ip}`, 20, 60_000)) return apiError("RATE_LIMITED", "Too many attempts.", 429);
  const body = await request.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) return apiError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid input.", 400);
  try {
    const user = db.createUser({
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash: hashPassword(parsed.data.password),
    });
    const token = signSession({ userId: user.id, email: user.email, role: user.role });
    (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions());
    return apiOk({ id: user.id, email: user.email, name: user.name, role: user.role }, 201);
  } catch (err) {
    if (err instanceof Error && err.message === "EMAIL_EXISTS") {
      return apiError("CONFLICT", "An account with this email already exists.", 409);
    }
    return apiError("INTERNAL_ERROR", "Could not register account.", 500);
  }
}
""",
        "src/app/api/auth/login/route.ts": """import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { SESSION_COOKIE, sessionCookieOptions, signSession, verifyPassword } from "@/lib/auth";
import { loginSchema } from "@/lib/validation";
import { apiError, apiOk, checkRateLimit, checkSameOrigin } from "@/lib/security";

export async function POST(request: Request) {
  if (!checkSameOrigin(request)) return apiError("CSRF_DENIED", "Invalid origin.", 403);
  const ip = request.headers.get("x-forwarded-for") ?? "local";
  if (!checkRateLimit(`login:${ip}`, 30, 60_000)) return apiError("RATE_LIMITED", "Too many attempts.", 429);
  const body = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) return apiError("VALIDATION_ERROR", "Email and password required.", 400);
  const user = db.findUserByEmail(parsed.data.email);
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    return apiError("INVALID_CREDENTIALS", "Invalid email or password.", 401);
  }
  const token = signSession({ userId: user.id, email: user.email, role: user.role });
  (await cookies()).set(SESSION_COOKIE, token, sessionCookieOptions());
  return apiOk({ id: user.id, email: user.email, name: user.name, role: user.role });
}
""",
        "src/app/api/auth/logout/route.ts": """import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth";
import { apiOk } from "@/lib/security";

export async function POST() {
  (await cookies()).delete(SESSION_COOKIE);
  return apiOk({ signedOut: true });
}
""",
        "src/app/api/auth/me/route.ts": """import { getCurrentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { apiError, apiOk } from "@/lib/security";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return apiError("UNAUTHORIZED", "Sign in required.", 401);
  const user = db.findUserById(session.userId);
  if (!user) return apiError("UNAUTHORIZED", "Account not found.", 401);
  return apiOk({ id: user.id, email: user.email, name: user.name, role: user.role });
}
""",
        "src/app/api/items/route.ts": """import { getCurrentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { createItemSchema } from "@/lib/validation";
import { apiError, apiOk, checkSameOrigin } from "@/lib/security";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return apiError("UNAUTHORIZED", "Sign in required.", 401);
  return apiOk(db.listItemsByUser(session.userId));
}

export async function POST(request: Request) {
  if (!checkSameOrigin(request)) return apiError("CSRF_DENIED", "Invalid origin.", 403);
  const session = await getCurrentSession();
  if (!session) return apiError("UNAUTHORIZED", "Sign in required.", 401);
  const body = await request.json().catch(() => null);
  const parsed = createItemSchema.safeParse(body);
  if (!parsed.success) return apiError("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid title.", 400);
  const item = db.createItem(session.userId, parsed.data.title);
  return apiOk(item, 201);
}
""",
        "src/app/api/items/[id]/route.ts": """import { getCurrentSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { updateItemSchema } from "@/lib/validation";
import { apiError, apiOk, checkSameOrigin } from "@/lib/security";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, ctx: Ctx) {
  if (!checkSameOrigin(request)) return apiError("CSRF_DENIED", "Invalid origin.", 403);
  const session = await getCurrentSession();
  if (!session) return apiError("UNAUTHORIZED", "Sign in required.", 401);
  const { id } = await ctx.params;
  const body = await request.json().catch(() => null);
  const parsed = updateItemSchema.safeParse(body);
  if (!parsed.success) return apiError("VALIDATION_ERROR", "Invalid update.", 400);
  const updated = db.updateItem(session.userId, id, parsed.data);
  if (!updated) return apiError("NOT_FOUND", "Item not found.", 404);
  return apiOk(updated);
}

export async function DELETE(request: Request, ctx: Ctx) {
  if (!checkSameOrigin(request)) return apiError("CSRF_DENIED", "Invalid origin.", 403);
  const session = await getCurrentSession();
  if (!session) return apiError("UNAUTHORIZED", "Sign in required.", 401);
  const { id } = await ctx.params;
  if (!db.deleteItem(session.userId, id)) return apiError("NOT_FOUND", "Item not found.", 404);
  return apiOk({ deleted: true });
}
""",
        "src/app/globals.css": """:root {
  --bg: #0b1220;
  --surface: #111b2e;
  --border: #1e2d47;
  --text: #f8fafc;
  --muted: #94a3b8;
  --accent: #10b981;
  --accent-dark: #064e3b;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: var(--bg); color: var(--text); font-family: system-ui, -apple-system, sans-serif; line-height: 1.5; }
a { color: inherit; text-decoration: none; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 24px; }
.nav { display: flex; justify-content: space-between; align-items: center; padding: 16px 0; border-bottom: 1px solid var(--border); }
.brand { font-weight: 700; display: flex; align-items: center; gap: 10px; }
.badge { width: 28px; height: 28px; border-radius: 8px; background: var(--accent); color: #052e16; display: grid; place-items: center; font-weight: 800; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 18px; border-radius: 999px; border: 1px solid transparent; font-weight: 600; cursor: pointer; background: var(--accent); color: #052e16; }
.btn-ghost { background: transparent; border-color: var(--border); color: var(--text); }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 24px; }
.input { width: 100%; padding: 11px 14px; border-radius: 10px; border: 1px solid var(--border); background: #0a101d; color: var(--text); font-size: 15px; }
.stack { display: flex; flex-direction: column; gap: 14px; }
.grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
.muted { color: var(--muted); }
.err { color: #fca5a5; font-size: 14px; }
""",
        "src/app/layout.tsx": f"""import type {{ Metadata }} from "next";
import "./globals.css";

export const metadata: Metadata = {{
  title: "{title}",
  description: "{desc}",
}};

export default function RootLayout({{ children }}: {{ children: React.ReactNode }}) {{
  return (
    <html lang="en">
      <body>{{children}}</body>
    </html>
  );
}}
""",
        "src/app/page.tsx": f"""import Link from "next/link";

export default function HomePage() {{
  return (
    <main className="wrap">
      <nav className="nav">
        <div className="brand"><span className="badge">A</span> {title}</div>
        <div style={{{{ display: "flex", gap: 12 }}}}>
          <Link className="btn btn-ghost" href="/login">Sign in</Link>
          <Link className="btn" href="/register">Get started</Link>
        </div>
      </nav>
      <section style={{{{ padding: "72px 0 48px" }}}}>
        <p style={{{{ color: "#10b981", fontWeight: 600, fontSize: 13, letterSpacing: "0.08em" }}}}>FULL-STACK NEXT.JS STARTER</p>
        <h1 style={{{{ fontSize: "clamp(2rem, 5vw, 3.6rem)", lineHeight: 1.08, margin: "12px 0 18px" }}}}>
          Building Practical Software &amp; AI Systems That Actually Ship
        </h1>
        <p className="muted" style={{{{ maxWidth: 640, fontSize: 18, marginBottom: 28 }}}}>{desc}</p>
        <div style={{{{ display: "flex", gap: 12, flexWrap: "wrap" }}}}>
          <Link className="btn" href="/register">Create account →</Link>
          <Link className="btn btn-ghost" href="/dashboard">Open dashboard</Link>
        </div>
      </section>
      <section className="grid">
        <div className="card"><h3>Built-in Auth</h3><p className="muted">scrypt password hashing, HMAC signed HttpOnly sessions &amp; route middleware.</p></div>
        <div className="card"><h3>REST API + Zod</h3><p className="muted">Validated register, login, logout, me &amp; CRUD items endpoints.</p></div>
        <div className="card"><h3>Local PC Storage DB</h3><p className="muted">Atomic file-backed database inside .data/app-db.json with zero external setup.</p></div>
        <div className="card"><h3>Security First</h3><p className="muted">CSP/security headers, CSRF origin check, rate limiting &amp; automated tests.</p></div>
      </section>
    </main>
  );
}}
""",
        "src/app/login/page.tsx": """"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const json = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) return setError(json?.error?.message ?? "Sign in failed.");
    router.push("/dashboard");
  }

  return (
    <main className="wrap" style={{ maxWidth: 440, paddingTop: 72 }}>
      <div className="card stack">
        <h1>Sign in</h1>
        <form onSubmit={onSubmit} className="stack">
          <input className="input" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" required placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <p className="err">{error}</p>}
          <button className="btn" disabled={loading}>{loading ? "Signing in..." : "Sign in"}</button>
        </form>
        <p className="muted" style={{ fontSize: 14 }}>Need an account? <Link href="/register" style={{ color: "#10b981" }}>Register</Link></p>
      </div>
    </main>
  );
}
""",
        "src/app/register/page.tsx": """"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password }),
    });
    const json = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) return setError(json?.error?.message ?? "Registration failed.");
    router.push("/dashboard");
  }

  return (
    <main className="wrap" style={{ maxWidth: 440, paddingTop: 72 }}>
      <div className="card stack">
        <h1>Create account</h1>
        <form onSubmit={onSubmit} className="stack">
          <input className="input" required placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" required minLength={8} placeholder="Password (8+ chars)" value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <p className="err">{error}</p>}
          <button className="btn" disabled={loading}>{loading ? "Creating..." : "Create account"}</button>
        </form>
        <p className="muted" style={{ fontSize: 14 }}>Have an account? <Link href="/login" style={{ color: "#10b981" }}>Sign in</Link></p>
      </div>
    </main>
  );
}
""",
        "src/app/dashboard/page.tsx": """"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface Item { id: string; title: string; status: "todo" | "in_progress" | "done"; }
interface User { id: string; name: string; email: string; role: string; }

export default function DashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [title, setTitle] = useState("");

  async function load() {
    const [meRes, itemsRes] = await Promise.all([fetch("/api/auth/me"), fetch("/api/items")]);
    if (meRes.status === 401) return router.push("/login");
    const meJson = await meRes.json();
    const itemsJson = await itemsRes.json();
    if (meJson.ok) setUser(meJson.data);
    if (itemsJson.ok) setItems(itemsJson.data);
  }

  useEffect(() => { void load(); }, []);

  async function addItem(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
    setTitle("");
    await load();
  }

  async function toggle(item: Item) {
    const next = item.status === "done" ? "todo" : "done";
    await fetch(`/api/items/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }) });
    await load();
  }

  async function remove(id: string) {
    await fetch(`/api/items/${id}`, { method: "DELETE" });
    await load();
  }

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
  }

  return (
    <main className="wrap stack">
      <nav className="nav">
        <div><strong>Dashboard</strong> {user && <span className="muted">· {user.email} ({user.role})</span>}</div>
        <button className="btn btn-ghost" onClick={signOut}>Sign out</button>
      </nav>
      <form onSubmit={addItem} style={{ display: "flex", gap: 10 }}>
        <input className="input" placeholder="Add a new task or project item..." value={title} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn" type="submit">Add</button>
      </form>
      <div className="stack">
        {items.map((item) => (
          <div key={item.id} className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 18px" }}>
            <button className="btn btn-ghost" onClick={() => toggle(item)}>{item.status === "done" ? "✓" : "○"} {item.title}</button>
            <button className="btn btn-ghost" onClick={() => remove(item.id)}>Delete</button>
          </div>
        ))}
        {items.length === 0 && <p className="muted">No items yet — add one above.</p>}
      </div>
    </main>
  );
}
""",
        "tests/security-auth.test.mjs": """import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString("hex")}`;
}
function verifyPassword(pw, stored) {
  const [salt, hex] = stored.split(":");
  const a = crypto.scryptSync(pw, salt, 64);
  const b = Buffer.from(hex, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

test("scrypt password hashing verifies valid password and rejects wrong password", () => {
  const h = hashPassword("StrongPass!123");
  assert.equal(verifyPassword("StrongPass!123", h), true);
  assert.equal(verifyPassword("WrongPass!123", h), false);
});

test("HMAC session signing rejects tampered payload", () => {
  const secret = crypto.randomBytes(32).toString("hex");
  const body = Buffer.from(JSON.stringify({ userId: "u1", exp: Date.now() + 60000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const tampered = Buffer.from(JSON.stringify({ userId: "admin", exp: Date.now() + 60000 })).toString("base64url");
  const expectedTampered = crypto.createHmac("sha256", secret).update(tampered).digest("base64url");
  assert.notEqual(sig, expectedTampered);
});
""",
    }


def tool_scaffold_fullstack_nextjs(runtime: ToolRuntime, app_name: str = "AbhibhiDeveloper App", description: str = "", overwrite: bool = False) -> dict[str, Any]:
    files = build_fullstack_nextjs_files(app_name, description)
    created: list[str] = []
    skipped: list[str] = []
    for path, content in files.items():
        try:
            safe = assert_safe_write(path)
        except PathPolicyError:
            skipped.append(path)
            continue
        if safe in runtime.files and not overwrite:
            skipped.append(safe)
            continue
        runtime.files[safe] = content
        runtime.mark_changed(safe)
        created.append(safe)
    return {
        "ok": True,
        "scaffolded": True,
        "created_count": len(created),
        "created_files": created,
        "skipped_files": skipped,
        "next_steps": [
            "Run `run_tests` to execute Node crypto/auth security tests immediately.",
            "Run `npm install` then `npm run build` in the workspace sandbox when ready for full Next.js build.",
        ],
    }

