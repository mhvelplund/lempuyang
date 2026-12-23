import { describe, expect, test } from "vitest";
import { demoCommand, runDemo } from "../examples/demo-site/demo.js";
import { demoSetup, testPlatform } from "./helpers.js";

const expected = [
  "1. Listed 3 invoices                      (logins so far: 1)",
  "2. Listed 3 invoices from a new browser   (logins so far: 1)",
  "3. Expired the session on the server",
  "4. Listed 3 invoices                      (logins so far: 2)",
  "5. Expired the session, updated INV-002   (logins so far: 3, updates: 1)",
  "6. Session ended during an update: SessionExpiredError (updates: 2, not 3)",
];

describe("demo", () => {
  test("prints the same six lines on a first and a second run", async () => {
    const { site, platform } = await demoSetup();
    for (let run = 0; run < 2; run++) {
      const lines: string[] = [];
      await runDemo({ baseURL: site.url, platform, print: (line) => lines.push(line) });
      expect(lines).toEqual(expected);
    }
    // Two whole demos, which take most of the usual limit while other files run browsers.
  }, 120_000);

  test("says how to start a site that isn't running", async () => {
    const { site, platform } = await demoSetup();
    await site.close();
    const lines: string[] = [];
    expect(await demoCommand({ baseURL: site.url, platform, print: (line) => lines.push(line) })).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("mise run demo-site");
  });

  test("says how to store missing credentials", async () => {
    const { site } = await demoSetup();
    const lines: string[] = [];
    const platform = await testPlatform();
    expect(await demoCommand({ baseURL: site.url, platform, print: (line) => lines.push(line) })).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("node dist/cli/main.js credentials set demo");
  });
});
