import { defineConfig } from "vitest/config";

export default defineConfig({
  // Hooks close browsers, which is slow on a small CI runner.
  test: { include: ["build/test/**/*.test.js"], testTimeout: 30_000, hookTimeout: 30_000 },
});
