import { describe, expect, onTestFinished, test, vi } from "vitest";
import { InvoiceApiImpl, type Invoice } from "../examples/demo-site/invoice-api.js";
import type { PageLoad } from "../examples/demo-site/server.js";
import { RateLimitedError } from "../src/errors.js";
import { Pacer } from "../src/pacing/pacer.js";
import { replaySafe } from "../src/replay-safe.js";
import { demoSetup } from "./helpers.js";

const invoice: Invoice = { id: "INV-002", customer: "", amount: 42 };
const names = (loads: PageLoad[]) => loads.map((load) => `${load.method} ${load.path}`);
const INTERVAL = 1000;

/** Notes when the pacer lets each page load start. The site sees it later, by as much as the machine is busy. */
function releaseTimes(): number[] {
  const times: number[] = [];
  const loaded = Pacer.prototype.loaded;
  const spy = vi.spyOn(Pacer.prototype, "loaded").mockImplementation(function (this: Pacer) {
    times.push(Date.now());
    loaded.call(this);
  });
  onTestFinished(() => spy.mockRestore());
  return times;
}

const expectApart = (times: number[]) => {
  for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(INTERVAL);
};

/** Each load was let go a full interval after the one before, and didn't reach the site until then. */
function expectSpaced(releases: number[], loads: PageLoad[]) {
  expect(releases).toHaveLength(loads.length);
  expectApart(releases);
  loads.forEach((load, i) => expect(load.at).toBeGreaterThanOrEqual(releases[i]!));
}

async function limited(call: Promise<unknown>): Promise<RateLimitedError> {
  const error = await call.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(RateLimitedError);
  return error as RateLimitedError;
}

/** A logged-in API and the page loads made after that. */
async function loggedIn<T extends InvoiceApiImpl>(
  implementation: new () => T,
  options: { minPageIntervalMs?: number } = { minPageIntervalMs: 0 },
) {
  const setup = await demoSetup();
  // demoSetup() sets 0, so passing undefined here gives the default.
  const api = await setup.api(implementation, { minPageIntervalMs: undefined, ...options } as { minPageIntervalMs?: number });
  await api.authenticate();
  await (api as unknown as InvoiceApiImpl).getInvoices();
  const before = (await setup.stats()).pageLoads.length;
  const loads = async () => (await setup.stats()).pageLoads.slice(before);
  return { ...setup, api, loads };
}

describe("spacing", () => {
  test("by default, parallel calls load pages a second apart", async () => {
    const releases = releaseTimes();
    const { api, loads } = await loggedIn(InvoiceApiImpl, {});
    const before = releases.length;
    await Promise.all(Array.from({ length: 5 }, () => api.getInvoices()));
    expect(await loads()).toHaveLength(5);
    expectSpaced(releases.slice(before), await loads());
  });

  test("with 0 they don't wait", async () => {
    const { api, loads } = await loggedIn(InvoiceApiImpl);
    await Promise.all(Array.from({ length: 5 }, () => api.getInvoices()));
    const times = (await loads()).map((load) => load.at);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2000);
  });

  test("login pages are paced too", async () => {
    const releases = releaseTimes();
    const { api, stats } = await demoSetup();
    await (await api(InvoiceApiImpl, { minPageIntervalMs: INTERVAL })).getInvoices();
    const loads = (await stats()).pageLoads;
    expect(names(loads)).toEqual(["GET /login", "POST /login", "GET /invoices", "GET /invoices", "GET /invoices"]);
    // The third load is the redirect after the form post, which uses no turn.
    expectSpaced(releases, [loads[0]!, loads[1]!, loads[3]!, loads[4]!]);
  });

  test("a limited iframe doesn't back off the site", async () => {
    class Widget extends InvoiceApiImpl {
      @replaySafe
      async withFrame(): Promise<void> {
        await this.page.goto("/invoices");
        await fetch(new URL("/__test/limit-requests?retryAfter=120", this.page.url()), { method: "POST" });
        await this.page.evaluate(
          () =>
            new Promise((resolve) => {
              const frame = Object.assign(document.createElement("iframe"), { src: "/invoices", onload: resolve });
              document.body.append(frame);
            }),
        );
      }
    }
    const { api } = await loggedIn(Widget);
    await api.withFrame();
    expect(await api.getInvoices()).toHaveLength(3);
  });

  test("iframes and redirects use no turn", async () => {
    class Frames extends InvoiceApiImpl {
      @replaySafe
      async frameAndRedirect(): Promise<number> {
        await this.page.goto("/invoices");
        const started = Date.now();
        await this.page.evaluate(
          () =>
            new Promise((resolve) => {
              const frame = Object.assign(document.createElement("iframe"), { src: "/invoices", onload: resolve });
              document.body.append(frame);
            }),
        );
        const framed = Date.now() - started;
        await this.page.goto("/");
        return framed;
      }
    }
    const { api, loads } = await loggedIn(Frames, { minPageIntervalMs: 1000 });
    expect(await api.frameAndRedirect()).toBeLessThan(700);
    const made = await loads();
    expect(names(made)).toEqual(["GET /invoices", "GET /invoices", "GET /", "GET /invoices"]);
    expect(made[3]!.at - made[2]!.at).toBeLessThan(500);
  });

  test("waitForTurn() spaces a request made with context.request", async () => {
    class Requests extends InvoiceApiImpl {
      @replaySafe
      async request() {
        await this.page.goto("/invoices");
        await this.waitForTurn();
        await this.context.request.get("/invoices/INV-001");
      }
    }
    const releases = releaseTimes();
    const { api, loads } = await loggedIn(Requests, { minPageIntervalMs: INTERVAL });
    const before = releases.length;
    await api.request();
    expectSpaced(releases.slice(before), await loads());
  });

  test("a popup loads at once, and the next load is spaced after it", async () => {
    class Popups extends InvoiceApiImpl {
      @replaySafe
      async popup() {
        await this.page.goto("/invoices");
        const [popup] = await Promise.all([
          this.page.waitForEvent("popup"),
          this.page.evaluate(() => void window.open("/invoices/INV-001")),
        ]);
        await popup.waitForLoadState();
        await popup.close();
        await this.page.goto("/invoices");
      }
    }
    const releases = releaseTimes();
    const { api, loads } = await loggedIn(Popups, { minPageIntervalMs: INTERVAL });
    const before = releases.length;
    await api.popup();
    const [page, popup, next] = await loads();
    const [, noted, released] = releases.slice(before);
    expect(popup!.at - page!.at).toBeLessThan(700);
    // The popup's own load can't be held back, so it may reach the site before the pacer hears of it.
    expectApart([noted!, released!]);
    expect(next!.at).toBeGreaterThanOrEqual(released!);
  });

  test("pacing leaves the browser cache on", async () => {
    class Twice extends InvoiceApiImpl {
      @replaySafe
      async twice() {
        await this.page.goto("/invoices");
        await this.page.goto("/invoices");
      }
    }
    const { api, stats } = await loggedIn(Twice, { minPageIntervalMs: 50 });
    await api.twice();
    const assets = (await stats()).assetLoads;
    await api.twice();
    expect((await stats()).assetLoads).toBe(assets);
  });
});

describe("backing off", () => {
  test.each([
    ["limit-requests?retryAfter=100", 100],
    ["limit-requests", 60],
    ["limit-requests?status=503&retryAfter=100", 100],
  ])("%s ends the call with a matching retryAt, without a repeat", async (limit, seconds) => {
    const { api, control, loads } = await loggedIn(InvoiceApiImpl);
    await control(limit);
    const started = Date.now();
    const error = await limited(api.getInvoices());
    expect(error.retryAt.getTime() - started).toBeGreaterThanOrEqual(seconds * 1000);
    expect(error.retryAt.getTime() - started).toBeLessThan(seconds * 1000 + 5000);
    expect(error.mayHavePartlyCompleted).toBe(false);

    await limited(api.getInvoices());
    await limited(api.authenticate());
    expect(await loads()).toHaveLength(1);
  });

  test("a 503 without Retry-After doesn't limit", async () => {
    const { api, control } = await loggedIn(InvoiceApiImpl);
    await control("limit-requests?status=503");
    await api.getInvoices();
    expect(await api.getInvoices()).toHaveLength(3);
  });

  test("a short back-off is waited out", async () => {
    const { api, control } = await loggedIn(InvoiceApiImpl);
    await control("limit-requests?retryAfter=2");
    await limited(api.getInvoices());
    const started = Date.now();
    expect(await api.getInvoices()).toHaveLength(3);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  });

  test("a limit on an update's own page load may have partly completed", async () => {
    const { control, stats, api: makeApi } = await demoSetup();
    class Limited extends InvoiceApiImpl {
      override async updateInvoice(changed: Invoice) {
        await control("limit-requests?retryAfter=100");
        await super.updateInvoice(changed);
      }
    }
    const api = await makeApi(Limited);
    expect((await limited(api.updateInvoice(invoice))).mayHavePartlyCompleted).toBe(true);
    expect((await stats()).updates).toBe(0);
  });

  test("a limit on the check before an update hasn't changed anything", async () => {
    const { api, control, stats } = await loggedIn(InvoiceApiImpl);
    await control("limit-requests?retryAfter=100");
    expect((await limited(api.updateInvoice(invoice))).mayHavePartlyCompleted).toBe(false);
    expect((await stats()).updates).toBe(0);
  });

  test("a limit during login doesn't count as rejected", async () => {
    const { api, control, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await control("limit-requests?retryAfter=1");
    await limited(invoices.getInvoices());
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await stats()).toMatchObject({ logins: 1, failedLogins: 0 });
  });

  test("a method that swallows the failed load still ends with RateLimitedError", async () => {
    class Swallows extends InvoiceApiImpl {
      @replaySafe
      async swallow() {
        await this.page.goto("/invoices").catch(() => {});
        return "ok";
      }
    }
    const { api, control } = await loggedIn(Swallows);
    await control("limit-requests?retryAfter=100");
    await limited(api.swallow());
  });

  test("a limit on a popup ends the call that opened it", async () => {
    const { control, api: makeApi } = await demoSetup();
    class Popups extends InvoiceApiImpl {
      @replaySafe
      async popup() {
        await this.page.goto("/invoices");
        await control("limit-requests?retryAfter=100");
        const [popup] = await Promise.all([
          this.page.waitForEvent("popup"),
          this.page.evaluate(() => void window.open("/invoices/INV-001")),
        ]);
        await popup.waitForLoadState();
      }
    }
    await limited((await makeApi(Popups)).popup());
  });
});
