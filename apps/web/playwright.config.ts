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
    // Responsive audit: registered only when AUDIT_BASE_URL is set, so a plain
    // `playwright test` / `pnpm verify --e2e` never runs it against an unserved port.
    ...(process.env.AUDIT_BASE_URL
      ? [
          {
            name: "audit",
            testMatch: /responsive-audit\.spec\.ts/,
            retries: 0,
            use: { baseURL: process.env.AUDIT_BASE_URL },
          },
        ]
      : []),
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
