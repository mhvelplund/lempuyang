import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { InvoiceApiImpl, type InvoiceApi } from "../examples/demo-site/invoice-api.js";
import { cached } from "../src/cached.js";
import { createApiWith, type ApiCache } from "../src/create-api.js";
import { describeTools } from "../src/mcp/describe-tools.js";
import { mcpPrompts } from "../src/mcp/prompts.js";
import { replaySafe } from "../src/replay-safe.js";
import { demoSetup, mcpClient, testPlatform } from "./helpers.js";

/** What a test does while a method runs. */
let during: () => Promise<unknown> = async () => {};

class Cached extends InvoiceApiImpl {
  @replaySafe
  @cached()
  override async getInvoices() {
    const invoices = await super.getInvoices();
    await during();
    return invoices;
  }

  @cached()
  @replaySafe
  override async getInvoice(id: string) {
    return super.getInvoice(id);
  }

  @replaySafe
  @cached({ maxAgeMs: 60_000 })
  async first(ids: string[]) {
    await this.page.goto("/invoices");
    return ids.shift();
  }
}

async function setup(options: Parameters<typeof demoSetup>[0] = {}) {
  during = async () => {};
  const demo = await demoSetup(options);
  const loads = async () => (await demo.stats()).pageLoads.filter((load) => load.path.startsWith("/invoices")).length;
  /** The page loads that `work` causes. */
  const loading = async (work: () => Promise<unknown>) => {
    const before = await loads();
    await work();
    return (await loads()) - before;
  };
  return { ...demo, loading };
}

async function entries(folder: string): Promise<string[]> {
  const found = await readdir(folder, { recursive: true }).catch(() => []);
  return found.filter((name) => name.endsWith(".bin") && !name.endsWith("session.bin"));
}

describe("a cached method", () => {
  test("loads once, also for a new program, which starts no browser", async () => {
    const { api, loading } = await setup();
    const one = await api(Cached);
    const invoices = await one.getInvoices();
    expect(await loading(async () => expect(await one.getInvoices()).toEqual(invoices))).toBe(0);
    await one.close();
    const two = await api(Cached, { launch: { executablePath: "C:/no-such-browser.exe" } });
    expect(await loading(async () => expect(await two.getInvoices()).toEqual(invoices))).toBe(0);
  });

  test("loads separately for different arguments", async () => {
    const { api, loading } = await setup();
    const invoices = await api(Cached);
    await invoices.getInvoice("INV-001");
    expect(await loading(() => invoices.getInvoice("INV-002"))).toBe(1);
    expect(await loading(() => invoices.getInvoice("INV-001"))).toBe(0);
  });

  test("takes its key from the arguments as they were given", async () => {
    const { api, loading } = await setup();
    const invoices = await api(Cached);
    expect(await invoices.first(["a", "b"])).toBe("a");
    expect(await loading(async () => expect(await invoices.first(["a", "b"])).toBe("a"))).toBe(0);
  });

  test("loads again after invalidate()", async () => {
    const { api, loading } = await setup();
    const invoices = await api(Cached);
    const all = async () => {
      await invoices.getInvoices();
      await invoices.getInvoice("INV-001");
      await invoices.getInvoice("INV-002");
    };
    await all();
    await invoices.invalidate("getInvoice", "INV-002");
    expect(await loading(all)).toBe(1);
    await invoices.invalidate("getInvoice");
    expect(await loading(all)).toBe(2);
    await invoices.invalidate();
    expect(await loading(all)).toBe(3);
  });

  test("stores the real result when the session expires during the call", async () => {
    const { api, loading, control } = await setup();
    const invoices = await api(Cached);
    await invoices.getInvoice("INV-001");
    await control("expire-sessions");
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await loading(async () => expect(await invoices.getInvoices()).toHaveLength(3))).toBe(0);
  });

  test("runs again after it returned null or threw", async () => {
    const { api, loading, control } = await setup();
    const invoices = await api(Cached);
    expect(await invoices.getInvoice("INV-999")).toBeNull();
    expect(await loading(() => invoices.getInvoice("INV-999"))).toBe(1);
    await control("break-next");
    await expect(invoices.getInvoice("INV-001")).rejects.toThrow();
    expect(await loading(async () => expect(await invoices.getInvoice("INV-001")).not.toBeNull())).toBe(1);
  });

  test("doesn't store the old user's result after the username changed", async () => {
    const { api, account } = await setup();
    const invoices = await api(Cached);
    during = async () => {
      // What `credentials set` with another username does, followed by another program signing in.
      await account.deleteSession();
      await account.getOrCreateKey();
    };
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await entries(account.folder)).toEqual([]);
  });

  test("doesn't store the old user's result when a new login happens during the call", async () => {
    const { api, account } = await setup();
    const invoices = await api(Cached);
    during = async () => {
      during = async () => {};
      await account.deleteSession();
      await invoices.authenticate();
    };
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await entries(account.folder)).toEqual([]);
  });

  test("doesn't store a result that was invalidated while it was read", async () => {
    const { api, loading } = await setup();
    const invoices = await api(Cached);
    during = () => invoices.invalidate("getInvoices");
    await invoices.getInvoices();
    during = async () => {};
    expect(await loading(() => invoices.getInvoices())).toBe(1);
  });

  test("returns its result with a warning when the cache can't be written", async () => {
    const { api, platform } = await setup();
    const blocked = path.join(platform.dataRoot, "a-file");
    await writeFile(blocked, "");
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    onTestFinished(() => warnings.mockRestore());
    const invoices = await api(Cached, { cacheDir: blocked });
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/^lempuyang couldn't cache a result \([A-Z]+\)\.$/));
  });

  test("keeps results in cacheDir, or by default with the account", async () => {
    const { api, account, platform, loading } = await setup();
    const invoices = await api(Cached);
    await invoices.getInvoices();
    expect(await entries(path.join(account.folder, "cache"))).toHaveLength(1);
    await account.deleteAll();
    expect(await entries(platform.dataRoot)).toEqual([]);

    await account.setCredentials({ username: "demo", password: "correct-horse" });
    const cacheDir = path.join(platform.dataRoot, "elsewhere");
    const other = await api(Cached, { cacheDir });
    await other.getInvoices();
    expect(await entries(cacheDir)).toHaveLength(1);
    expect(await loading(() => other.getInvoices())).toBe(0);
  });

  test("answers over MCP while the site is unreachable, and a tool can invalidate", async () => {
    const { api, site, loading } = await setup();
    const invoices = await api(Cached, { prompts: mcpPrompts() });
    const tools = describeTools<InvoiceApi & ApiCache<InvoiceApi>>()({
      list_invoices: {
        description: "List all invoices.",
        effect: "reads",
        input: z.object({ refresh: z.boolean().default(false) }),
        call: async (scoped, { refresh }) => {
          if (refresh) await scoped.invalidate("getInvoices");
          return scoped.getInvoices();
        },
      },
    });
    const { call } = await mcpClient<InvoiceApi & ApiCache<InvoiceApi>>(invoices, tools);
    expect((await call("list_invoices")).isError).toBe(false);
    expect(await loading(() => call("list_invoices", { refresh: true }))).toBe(1);
    await site.close();
    expect((await call("list_invoices")).isError).toBe(false);
    expect((await call("list_invoices", { refresh: true })).isError).toBe(true);
  });
});

class Base extends InvoiceApiImpl {
  @cached()
  async unmarked() {
    return 1;
  }
}

class TakesName extends Cached {
  async invalidate() {}
}

class ZeroAge extends InvoiceApiImpl {
  @replaySafe
  @cached({ maxAgeMs: 0 })
  async read() {
    return 1;
  }
}

class NotANumber extends InvoiceApiImpl {
  @replaySafe
  @cached({ maxAgeMs: NaN })
  async read() {
    return 1;
  }
}

describe("createApi() with caching", () => {
  const options = { site: "demo", baseURL: "http://127.0.0.1:1" };

  test.each([
    ["@cached without @replaySafe", Base, {}, "@replaySafe"],
    ["a method named invalidate", TakesName, {}, '"invalidate"'],
    ["a maxAgeMs of zero", ZeroAge, {}, "maxAgeMs"],
    ["a maxAgeMs that isn't a number", NotANumber, {}, "maxAgeMs"],
    ["an empty cacheDir", Cached, { cacheDir: "" }, "cacheDir"],
  ])("rejects %s", async (_name, implementation, extra, message) => {
    const made = createApiWith(implementation as new () => InvoiceApiImpl, { ...options, ...extra }, await testPlatform());
    await expect(made).rejects.toThrow(message);
  });

  test.each(["updateInvoice", "missing"])("refuses to invalidate %s", async (name) => {
    const api = await createApiWith(Cached, options, await testPlatform());
    onTestFinished(() => api.close());
    await expect(api.invalidate(name as "updateInvoice")).rejects.toThrow("@cached");
  });
});
