import { defineConfig } from "vitest/config";

// A hosted Windows runner is several times slower at driving browsers than a developer machine.
const limit = process.env["CI"] && process.platform === "win32" ? 120_000 : 30_000;

export default defineConfig({
  // Hooks close browsers, which takes as long as a slow test.
  test: { include: ["build/test/**/*.test.js"], testTimeout: limit, hookTimeout: limit },
});
