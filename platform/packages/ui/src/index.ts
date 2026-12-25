import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const DESIGN_TOKENS = {
  colors: {
    background: "#060606",
    surface: "#0d0d0d",
    elevated: "#141414",
    border: "rgba(255,255,255,0.1)",
    borderStrong: "rgba(255,255,255,0.18)",
    text: "#f5f5f5",
    textMuted: "#9c9c9c",
    textFaint: "#6d6d6d",
    accent: "#bfd0ff",
    success: "#7ee2a8",
    warning: "#f5c26b",
    danger: "#ff7a7a",
  },
  radii: {
    sm: 12,
    md: 18,
    lg: 24,
    xl: 32,
    pill: 999,
  },
  fontFamily: "'Onest', system-ui, sans-serif",
  motion: {
    fast: "160ms cubic-bezier(0.22, 1, 0.36, 1)",
    base: "280ms cubic-bezier(0.22, 1, 0.36, 1)",
    slow: "600ms cubic-bezier(0.22, 1, 0.36, 1)",
  },
} as const;

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}
