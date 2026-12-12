import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 1,
  reporter: [["html", { open: "never" }]],
  use: {
    baseURL: "https://localhost:3000",
    ignoreHTTPSErrors: true,
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "light",
      testIgnore: /responsive-audit\.spec\.ts/,
      use: { colorScheme: "light", storageState: "./playwright/.auth/user.json" },
      dependencies: ["setup"],
    },
    {
      name: "dark",
      testIgnore: /responsive-audit\.spec\.ts/,
      use: { colorScheme: "dark", storageState: "./playwright/.auth/user.json" },
      dependencies: ["setup"],
    },
    // Responsive audit: self-contained (own JWT cookies, mocked API), so it
    // needs neither the setup project nor the Docker API. Run with
    //   AUDIT_BASE_URL=http://localhost:3210 pnpm exec playwright test --project=audit
    // against a dev server started from this checkout (see responsive-audit.spec.ts).
    {
      name: "audit",
      testMatch: /responsive-audit\.spec\.ts/,
      retries: 0,
      use: { baseURL: process.env.AUDIT_BASE_URL ?? "http://localhost:3210" },
    },
  ],
  // The audit (AUDIT_BASE_URL set) targets its own dev server and never touches
  // the Docker stack, so the stack probe below is skipped for it.
  webServer: process.env.AUDIT_BASE_URL
    ? undefined
    : {
        command: "echo 'Assumes Docker stack is running'",
        url: "https://localhost:3000",
        reuseExistingServer: true,
        ignoreHTTPSErrors: true,
      },
});
