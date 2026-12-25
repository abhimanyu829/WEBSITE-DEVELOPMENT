import type { ConnectorCategory, ConnectorProviderMetadata } from "./index";

const COMING_SOON: Array<[string, string, ConnectorCategory]> = [
  ["firebase", "Firebase", "Database & backend"], ["neon", "Neon", "Database & backend"], ["planetscale", "PlanetScale", "Database & backend"],
  ["mongodb-atlas", "MongoDB Atlas", "Database & backend"], ["postgresql", "PostgreSQL", "Database & backend"], ["mysql", "MySQL", "Database & backend"],
  ["redis", "Redis", "Database & backend"], ["upstash", "Upstash", "Database & backend"], ["airtable", "Airtable", "Database & backend"],
  ["convex", "Convex", "Database & backend"], ["appwrite", "Appwrite", "Database & backend"], ["aws", "AWS", "Cloud & storage"],
  ["azure", "Microsoft Azure", "Cloud & storage"], ["gcp", "Google Cloud", "Cloud & storage"], ["cloudflare-r2", "Cloudflare R2", "Cloud & storage"],
  ["aws-s3", "Amazon S3", "Cloud & storage"], ["azure-blob", "Azure Blob Storage", "Cloud & storage"], ["gcs", "Google Cloud Storage", "Cloud & storage"],
  ["google-drive", "Google Drive", "Cloud & storage"], ["dropbox", "Dropbox", "Cloud & storage"], ["onedrive", "Microsoft OneDrive", "Cloud & storage"],
  ["backblaze-b2", "Backblaze B2", "Cloud & storage"], ["netlify", "Netlify", "Hosting & deployment"], ["render", "Render", "Hosting & deployment"],
  ["railway", "Railway", "Hosting & deployment"], ["fly", "Fly.io", "Hosting & deployment"], ["digitalocean", "DigitalOcean", "Hosting & deployment"],
  ["hetzner", "Hetzner", "Hosting & deployment"], ["vultr", "Vultr", "Hosting & deployment"], ["github-pages", "GitHub Pages", "Hosting & deployment"],
  ["cloudflare-pages", "Cloudflare Pages", "Hosting & deployment"], ["aws-amplify", "AWS Amplify", "Hosting & deployment"], ["gitlab", "GitLab", "Version control & dev tools"],
  ["bitbucket", "Bitbucket", "Version control & dev tools"], ["docker-hub", "Docker Hub", "Version control & dev tools"], ["linear", "Linear", "Version control & dev tools"],
  ["jira", "Jira", "Version control & dev tools"], ["trello", "Trello", "Version control & dev tools"], ["figma", "Figma", "Version control & dev tools"],
  ["canva", "Canva", "Version control & dev tools"], ["gmail", "Gmail", "Communication"], ["google-workspace", "Google Workspace", "Communication"],
  ["outlook", "Microsoft Outlook", "Communication"], ["slack", "Slack", "Communication"], ["discord", "Discord", "Communication"],
  ["teams", "Microsoft Teams", "Communication"], ["twilio", "Twilio", "Communication"], ["whatsapp-business", "WhatsApp Business Cloud API", "Communication"],
  ["resend", "Resend", "Communication"], ["sendgrid", "SendGrid", "Communication"], ["mailchimp", "Mailchimp", "Communication"],
  ["paypal", "PayPal", "Payments & commerce"], ["paddle", "Paddle", "Payments & commerce"], ["lemonsqueezy", "Lemon Squeezy", "Payments & commerce"],
  ["hubspot", "HubSpot", "CRM & productivity"], ["salesforce", "Salesforce", "CRM & productivity"], ["pipedrive", "Pipedrive", "CRM & productivity"],
  ["notion", "Notion", "CRM & productivity"], ["google-sheets", "Google Sheets", "CRM & productivity"], ["zapier", "Zapier", "CRM & productivity"],
  ["make", "Make", "CRM & productivity"], ["calendly", "Calendly", "CRM & productivity"], ["google-analytics", "Google Analytics", "Analytics & monitoring"],
  ["search-console", "Google Search Console", "Analytics & monitoring"], ["posthog", "PostHog", "Analytics & monitoring"], ["sentry", "Sentry", "Analytics & monitoring"],
  ["datadog", "Datadog", "Analytics & monitoring"], ["grafana-cloud", "Grafana Cloud", "Analytics & monitoring"],
];

const ACTIVE: ConnectorProviderMetadata[] = [
  { key: "supabase", name: "Supabase", category: "Database & backend", description: "Postgres, auth, storage and edge functions.", authMethods: ["oauth", "api_key"], capabilities: ["read", "write"], requiredScopes: ["projects:read", "database:read"], planAvailability: ["starter", "pro", "business", "enterprise"], status: "active", docsUrl: "https://docs.getlayers.local/connectors/supabase" },
  { key: "github", name: "GitHub", category: "Version control & dev tools", description: "Repositories, commits, pull requests and Actions.", authMethods: ["oauth", "api_key"], capabilities: ["read", "deploy"], requiredScopes: ["repo:read", "user:read"], planAvailability: ["starter", "pro", "business", "enterprise"], status: "active", docsUrl: "https://docs.getlayers.local/connectors/github" },
  { key: "vercel", name: "Vercel", category: "Hosting & deployment", description: "Deploy static and Next.js projects to your Vercel account.", authMethods: ["oauth", "api_key"], capabilities: ["read", "deploy"], requiredScopes: ["projects:read", "deployments:write"], planAvailability: ["starter", "pro", "business", "enterprise"], status: "active", docsUrl: "https://docs.getlayers.local/connectors/vercel" },
  { key: "stripe", name: "Stripe", category: "Payments & commerce", description: "Products, prices, payment intents and webhooks.", authMethods: ["api_key"], capabilities: ["read"], requiredScopes: ["charges:read", "customers:read"], planAvailability: ["starter", "pro", "business", "enterprise"], status: "active", docsUrl: "https://docs.getlayers.local/connectors/stripe" },
  { key: "cloudflare", name: "Cloudflare", category: "Cloud & storage", description: "Zones, DNS records, cache purge, WAF and analytics.", authMethods: ["api_key"], capabilities: ["read", "write", "deploy"], requiredScopes: ["zone:read", "dns:edit", "cache:purge"], planAvailability: ["starter", "pro", "business", "enterprise"], status: "active", docsUrl: "https://docs.getlayers.local/connectors/cloudflare" },
];

export const CONNECTOR_CATALOG: ConnectorProviderMetadata[] = [
  ...ACTIVE,
  ...COMING_SOON.map(([key, name, category]): ConnectorProviderMetadata => ({
    key,
    name,
    category,
    description: `${name} integration - adapter coming soon.`,
    authMethods: ["oauth", "api_key"],
    capabilities: ["read"],
    requiredScopes: [],
    planAvailability: ["pro", "enterprise"],
    status: "coming_soon",
    docsUrl: `https://docs.getlayers.local/connectors/${key}`,
  })),
];

export interface CatalogStore {
  getOne<T = Record<string, unknown>>(table: string, filter: Record<string, unknown>): Promise<T | null>;
  insertRow(table: string, row: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** Idempotently seeds the connector catalog into the connector_providers table. */
export async function ensureProviderCatalog(store: CatalogStore): Promise<{ inserted: number; total: number }> {
  let inserted = 0;
  for (const provider of CONNECTOR_CATALOG) {
    const existing = await store.getOne("connector_providers", { key: provider.key });
    if (existing) continue;
    await store.insertRow("connector_providers", {
      key: provider.key,
      name: provider.name,
      category: provider.category,
      description: provider.description,
      auth_methods: provider.authMethods,
      capabilities: provider.capabilities,
      required_scopes: provider.requiredScopes,
      plan_availability: provider.planAvailability,
      status: provider.status,
      docs_url: provider.docsUrl,
      adapter_version: "1.0.0",
    });
    inserted += 1;
  }
  return { inserted, total: CONNECTOR_CATALOG.length };
}
