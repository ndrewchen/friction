import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // One relay port and one browser profile per test run: run serially.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
});
