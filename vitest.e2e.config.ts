import { defineConfig } from "vitest/config";

// Contacts a real site, so it has its own command and is never retried.
export default defineConfig({
  test: { include: ["build/test/**/*.e2e.js"], testTimeout: 120_000, hookTimeout: 120_000, fileParallelism: false },
});
