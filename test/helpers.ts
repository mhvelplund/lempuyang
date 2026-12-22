import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { DEMO_SEED, startDemoSite, type DemoMode, type DemoStats } from "../examples/demo-site/server.js";
import type { ApiBase } from "../src/api-base.js";
import { createApiWith, type ApiSession, type CreateApiOptions } from "../src/create-api.js";
import type { Tools } from "../src/mcp/describe-tools.js";
import { ToolHost, type ServeMcpOptions } from "../src/mcp/server.js";
import type { Platform } from "../src/platform/index.js";
import { AccountStore } from "../src/store/account.js";
import { parseSeed } from "../src/totp.js";
import { MemorySecrets } from "./memory-secrets.js";

export { MemorySecrets };

export async function testPlatform(): Promise<Platform & { secrets: MemorySecrets }> {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "lempuyang-test-"));
  onTestFinished(() => rm(dataRoot, { recursive: true, force: true, maxRetries: 5 }));
  return { secrets: new MemorySecrets(), dataRoot };
}

export const demoCredentials = { username: "demo", password: "correct-horse" };

/** A demo site and a platform that already holds its credentials. */
export async function demoSetup(
  options: { mode?: DemoMode; seed?: string; storeSeed?: boolean; onCode?(code: string): void } = {},
) {
  const { storeSeed, ...siteOptions } = options;
  const site = await startDemoSite(siteOptions);
  onTestFinished(() => site.close());
  const platform = await testPlatform();
  const account = new AccountStore(platform, "demo", "default");
  const totp = storeSeed ? parseSeed(options.seed ?? DEMO_SEED) : undefined;
  await account.setCredentials({ ...demoCredentials, ...(totp && { totp }) });
  const stats = async () => (await (await fetch(`${site.url}/__test/stats`)).json()) as DemoStats;
  const control = async (what: string) => {
    await fetch(`${site.url}/__test/${what}`, { method: "POST" });
  };
  async function api<T extends ApiBase>(implementation: new () => T, options: Partial<CreateApiOptions> = {}) {
    const made = await createApiWith(
      implementation,
      { site: "demo", baseURL: site.url, startPath: "/invoices", minPageIntervalMs: 0, ...options },
      platform,
    );
    // Registered last, so it runs before the site and the data folder are removed.
    onTestFinished(() => made.close());
    return made;
  }
  /** Answers the waiting sign-in request, as the user's phone would. */
  async function phone(answer: "approve" | "decline") {
    let id: string | undefined;
    while (!(id = /name="id" value="([^"]+)"/.exec(await (await fetch(`${site.url}/__phone`)).text())?.[1])) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await fetch(`${site.url}/__phone`, { method: "POST", redirect: "manual", body: new URLSearchParams({ id, answer }) });
  }
  return { site, platform, account, stats, control, api, phone };
}

/** An MCP client connected to a tool host for `api`, in memory. */
export async function mcpClient<A extends object>(
  api: A & ApiSession,
  tools: Tools<A>,
  options: Partial<ServeMcpOptions> = {},
) {
  const log: string[] = [];
  const host = new ToolHost(api, tools, { name: "test", ...options }, (text) => log.push(text));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await host.createServer().connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  onTestFinished(async () => {
    await client.close();
    await host.stop();
  });
  /** A tool call, with a refusal by the protocol reported like any other error. */
  async function call(name: string, args: Record<string, unknown> = {}, request?: { signal?: AbortSignal }) {
    try {
      const result = await client.callTool({ name, arguments: args }, request);
      const texts = result.content.map((block) => (block.type === "text" ? block.text : block.type));
      return { isError: result.isError === true, texts, text: texts.join("\n"), result };
    } catch (error) {
      const text = String(error);
      return { isError: true, texts: [text], text, result: undefined };
    }
  }
  return { client, host, log, call };
}
