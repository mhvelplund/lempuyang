import { describe, expect, test } from "vitest";
import { runDemoLogin } from "../examples/demo-site/demo-login.js";
import type { HumanPrompts } from "../src/human.js";
import { demoSetup, testPlatform } from "./helpers.js";

const silent: HumanPrompts = { showApproval: async () => {} };

async function run(baseURL: string, platform: Awaited<ReturnType<typeof testPlatform>>, prompts = silent) {
  const lines: string[] = [];
  const code = await runDemoLogin({ baseURL, platform, print: (line) => lines.push(line), prompts, headed: false });
  return { code, lines };
}

describe("demo-login", () => {
  test("with a stored seed prints only the invoices", async () => {
    const { site, platform } = await demoSetup({ mode: "totp", storeSeed: true });
    expect(await run(site.url, platform)).toEqual({ code: 0, lines: ["Listed 3 invoices."] });
  });

  test("says when an approval was given", async () => {
    const { site, platform, phone } = await demoSetup({ mode: "approval" });
    const result = await run(site.url, platform, { showApproval: () => phone("approve") });
    expect(result).toEqual({ code: 0, lines: ["Approved. Listed 3 invoices."] });
  });

  test("says how to pass a challenge", async () => {
    const { site, platform } = await demoSetup({ mode: "challenge" });
    const { code, lines } = await run(site.url, platform);
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.startsWith("HumanActionRequiredError")).toBe(true);
    expect(lines[0]).toContain("mise run demo-login -- --headed");
  });

  test("says how to start a site that isn't running", async () => {
    const { site, platform } = await demoSetup();
    await site.close();
    const { code, lines } = await run(site.url, platform);
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("mise run demo-site");
  });

  test("says how to store missing credentials", async () => {
    const { site } = await demoSetup();
    const { code, lines } = await run(site.url, await testPlatform());
    expect(code).toBe(1);
    expect(lines[0]).toContain("node dist/cli/main.js credentials set demo");
  });
});
