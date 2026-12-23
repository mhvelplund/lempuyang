import { defineConfig } from "vitest/config";

// Many browsers at once starve a small Windows CI runner, and timing tests then fail.
const crowded = Boolean(process.env["CI"]) && process.platform === "win32";

export default defineConfig({
  test: {
    include: ["build/test/**/*.test.js"],
    testTimeout: 30_000,
    // Hooks close browsers, which takes as long as a slow test.
    hookTimeout: 30_000,
    ...(crowded && { maxWorkers: 2 }),
  },
});
