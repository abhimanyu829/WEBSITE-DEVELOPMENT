import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const externalServer = Boolean(process.env.E2E_BASE_URL);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  ...(externalServer
    ? {}
    : {
        webServer: {
          command: "pnpm start",
          url: `${baseURL}/health/ready`,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          env: {
            ALLOW_DEMO_MODE: "true",
            NEXT_PUBLIC_APP_URL: baseURL,
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      }),
});
