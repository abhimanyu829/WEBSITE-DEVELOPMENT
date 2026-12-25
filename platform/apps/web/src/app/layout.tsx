import type { Metadata, Viewport } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { isClerkConfigured } from "@/lib/auth";
import { env } from "@/lib/env";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(env.appUrl),
  title: {
    default: "ABHIBHIDEVELOPER Studio — Cinematic AI sites, made easy",
    template: "%s · ABHIBHIDEVELOPER Studio",
  },
  description:
    "Fork a build-verified template, describe changes in plain English, preview live and publish in one click. Includes an admin-controlled AI model gateway, MCP server and Razorpay billing.",
  applicationName: "ABHIBHIDEVELOPER Studio",
  keywords: ["AI website builder", "Lovable alternative", "template library", "MCP server", "Next.js", "Razorpay", "Clerk", "Supabase"],
  openGraph: {
    title: "ABHIBHIDEVELOPER Studio — Cinematic AI sites, made easy",
    description: "Prompt-edit any template, preview live and host it on the internet. Agent-ready through MCP.",
    type: "website",
    siteName: "ABHIBHIDEVELOPER Studio",
    images: [{ url: "/brand/abhihideveloper-logo-512.png", width: 512, height: 512, alt: "ABHIBHIDEVELOPER" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "ABHIBHIDEVELOPER Studio — Cinematic AI sites, made easy",
    description: "Prompt-edit any template, preview live and host it. MCP-native.",
    images: ["/brand/abhihideveloper-logo-512.png"],
  },
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { url: "/brand/abhihideveloper-mark.svg", type: "image/svg+xml" },
    ],
    shortcut: "/favicon-32x32.png",
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#060606",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const clerkEnabled = isClerkConfigured();
  const tree = <>{children}</>;
  return (
    <html lang="en">
      <body>{clerkEnabled ? <ClerkProvider>{tree}</ClerkProvider> : tree}</body>
    </html>
  );
}
