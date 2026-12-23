import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, onTestFinished, test } from "vitest";
import { demoSetup } from "./helpers.js";

const child = fileURLToPath(new URL("fixtures/mcp-child.js", import.meta.url));

async function setup(mode?: "approval") {
  return demoSetup(mode ? { mode } : {});
}

/** The child as an assistant's program sees it, speaking the 2025 protocol by hand. */
function start(siteURL: string, dataRoot: string, scenario = "plain", marker?: string) {
  const server = spawn(process.execPath, [child, siteURL, dataRoot, scenario, ...(marker ? [marker] : [])]);
  onTestFinished(() => void server.kill());
  let out = "";
  let err = "";
  server.stdout.setEncoding("utf8").on("data", (text) => (out += text));
  server.stderr.setEncoding("utf8").on("data", (text) => (err += text));
  const exited = new Promise<number | null>((resolve) => server.on("close", resolve));
  const lines = () => out.split("\n").filter(Boolean);
  let id = 0;
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  function request(method: string, params: object) {
    const mine = ++id;
    send({ id: mine, method, params });
    return mine;
  }
  async function response(mine: number) {
    const find = () => lines().map((line) => JSON.parse(line)).find((message) => message.id === mine);
    await expect.poll(find, { timeout: 30_000 }).toBeDefined();
    return find();
  }
  async function connect() {
    const clientInfo = { name: "test", version: "0.0.0" };
    await response(request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo }));
    send({ method: "notifications/initialized" });
  }
  const callTool = (name: string, args: object = {}) => request("tools/call", { name, arguments: args });
  const call = async (name: string, args: object = {}) => (await response(callTool(name, args))).result;
  return { server, exited, lines, connect, callTool, call, errors: () => err, output: () => out };
}

/** Browser processes that were started with `marker`. */
async function browsers(marker: string): Promise<number> {
  if (process.platform === "linux") return linuxBrowsers(marker);
  const script = `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${marker}*' -and $_.Name -like 'chrom*' }).Count`;
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", script]);
  return Number(stdout);
}

async function linuxBrowsers(marker: string): Promise<number> {
  const found = await Promise.all(
    (await readdir("/proc"))
      .filter((name) => /^\d+$/.test(name))
      .map(async (pid) => {
        try {
          const program = await readFile(`/proc/${pid}/comm`, "utf8");
          return program.startsWith("chrom") && (await readFile(`/proc/${pid}/cmdline`, "utf8")).includes(marker);
        } catch {
          // The process ended while it was being read.
          return false;
        }
      }),
  );
  return found.filter(Boolean).length;
}

describe("over standard input and output", () => {
  test.each([
    ["the default client", undefined],
    ["a client of the newest protocol", { mode: "auto" as const }],
  ])("lists and calls tools with %s", async (_name, versionNegotiation) => {
    const { site, platform } = await setup();
    const client = new Client({ name: "test", version: "0.0.0" }, versionNegotiation ? { versionNegotiation } : {});
    const args = [child, site.url, platform.dataRoot, "plain"];
    await client.connect(new StdioClientTransport({ command: process.execPath, args, stderr: "ignore" }));
    onTestFinished(() => client.close());
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(["list_invoices", "update_invoice", "fail", "sign_in"]);
    const result = await client.callTool({ name: "list_invoices", arguments: {} });
    expect(JSON.stringify(result.content)).toContain("INV-002");
  });

  test("whatever else writes to standard output goes to standard error", async () => {
    const { site, platform } = await setup();
    const { connect, call, lines, errors, server, exited } = start(site.url, platform.dataRoot, "noisy");
    await connect();
    expect((await call("list_invoices")).isError).toBeUndefined();
    server.stdin.end();
    await exited;
    expect(errors()).toContain("noise from console.log");
    expect(errors()).toContain("noise from stdout");
    for (const line of lines()) expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
  });
});

describe("when the input ends", () => {
  test("an idle server closes its browser and exits", async () => {
    const { site, platform } = await setup();
    const marker = `--lempuyang-test=${randomUUID()}`;
    const { connect, call, server, exited } = start(site.url, platform.dataRoot, "plain", marker);
    await connect();
    await call("list_invoices");
    expect(await browsers(marker)).toBeGreaterThan(0);
    server.stdin.end();
    expect(await exited).toBe(0);
    await expect.poll(() => browsers(marker), { timeout: 10_000 }).toBe(0);
  });

  test("a running change is finished first", async () => {
    const { site, platform, stats } = await setup();
    const marker = `--lempuyang-test=${randomUUID()}`;
    const { connect, callTool, errors, server, exited } = start(site.url, platform.dataRoot, "slow-update", marker);
    await connect();
    callTool("update_invoice", { id: "INV-001", amount: 5 });
    await expect.poll(errors, { timeout: 20_000 }).toContain("updating");
    server.stdin.end();
    expect(await exited).toBe(0);
    expect((await stats()).updates).toBe(1);
    await expect.poll(() => browsers(marker), { timeout: 10_000 }).toBe(0);
  });

  test("a client that stopped reading the log doesn't crash the server", async () => {
    const { site, platform } = await setup();
    const { connect, call, server, exited } = start(site.url, platform.dataRoot);
    await connect();
    server.stderr.destroy();
    // Each failure writes to the log.
    await call("fail");
    await call("fail");
    server.stdin.end();
    expect(await exited).toBe(0);
  });

  test("a waiting approval doesn't keep the server alive", async () => {
    const { site, platform } = await setup("approval");
    const marker = `--lempuyang-test=${randomUUID()}`;
    const { connect, call, errors, server, exited } = start(site.url, platform.dataRoot, "plain", marker);
    await connect();
    await call("list_invoices");
    expect(errors()).toContain("Approval requested");
    const started = Date.now();
    server.stdin.end();
    expect(await exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect.poll(() => browsers(marker), { timeout: 10_000 }).toBe(0);
  });
});

describe("secrets", () => {
  async function secretsIn(dataRoot: string, ...passwords: string[]) {
    const cookies = await readFile(path.join(dataRoot, "cookies.txt"), "utf8").catch(() => "");
    return [...passwords, ...new Set(cookies.split("\n").filter(Boolean))];
  }

  test("no password or cookie value reaches a result, an error or the log", async () => {
    const { site, platform, control } = await setup();
    const { connect, call, output, errors, server, exited } = start(site.url, platform.dataRoot);
    await connect();
    await call("list_invoices");
    await control("expire-sessions");
    await call("list_invoices");
    await call("fail");
    server.stdin.end();
    await exited;
    const secrets = await secretsIn(platform.dataRoot, "correct-horse");
    // The password and both sessions.
    expect(secrets.length).toBeGreaterThanOrEqual(3);
    for (const secret of secrets) expect((output() + errors()).includes(secret)).toBe(false);
    expect(errors()).toContain("the scraper broke");
  });

  test.each([
    ["a refused login", undefined, "wrong-password", "wrong-horse"],
    ["an approval", "approval" as const, "plain", "correct-horse"],
  ])("nor after %s", async (_name, mode, scenario, password) => {
    const { site, platform } = await setup(mode);
    const { connect, call, output, errors, server, exited } = start(site.url, platform.dataRoot, scenario);
    await connect();
    expect((await call("list_invoices")).isError).toBe(true);
    server.stdin.end();
    await exited;
    for (const secret of await secretsIn(platform.dataRoot, password)) {
      expect((output() + errors()).includes(secret)).toBe(false);
    }
  });
});
