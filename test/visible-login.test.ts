import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import type { ApiBase, Credentials } from "../src/api-base.js";
import { HumanActionRequiredError } from "../src/errors.js";
import { performVisibleLogin } from "../src/visible-login.js";
import { demoCredentials, demoSetup } from "./helpers.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chromium", headless: true });
});
afterAll(async () => {
  await browser.close();
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Setup = Awaited<ReturnType<typeof demoSetup>>;
type Input = Parameters<typeof performVisibleLogin>[0];

/** Starts a visible login in a headless browser. The test plays the person on the first page. */
function start(demo: Setup, implementation: new () => ApiBase = InvoiceApiImpl, overrides: Partial<Input> = {}) {
  const pages: Page[] = [];
  const result = performVisibleLogin({
    browser,
    implementation,
    options: { site: "demo", baseURL: demo.site.url, startPath: "/invoices" },
    credentials: demoCredentials,
    accountId: demo.account.folder,
    previous: null,
    openPage: async (context) => {
      const page = await context.newPage();
      pages.push(page);
      return { page, limited: new Promise<never>(() => {}) };
    },
    waitForTurn: async () => {},
    pollMs: 50,
    ...overrides,
  });
  result.catch(() => {});
  const person = () => vi.waitUntil(() => pages[0]);
  return { result, person };
}

const onPage = (page: Page, path: string) => page.waitForURL((url) => url.pathname === path);
const press = (page: Page) => page.getByRole("button", { name: "I am a person" }).click();
const passwords = async (demo: Setup) =>
  (await demo.stats()).pageLoads.filter((load) => load.method === "POST" && load.path === "/login").length;
const challenge = { name: "HumanActionRequiredError", need: "challenge" };

async function signIn(page: Page) {
  await page.getByLabel("Username").fill(demoCredentials.username);
  await page.getByLabel("Password").fill(demoCredentials.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

describe("performVisibleLogin", () => {
  test("lets the person finish what login() couldn't", async () => {
    const demo = await demoSetup({ mode: "challenge" });
    const login = start(demo);
    const page = await login.person();
    await onPage(page, "/login/challenge");
    await press(page);
    expect((await login.result).cookies.map((c) => c.name)).toContain("session");
    expect(await passwords(demo)).toBe(1);
  });

  test("without credentials opens startPath and never calls login()", async () => {
    let runs = 0;
    class Counted extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        runs++;
        await super.login(page, credentials);
      }
    }
    const demo = await demoSetup();
    const login = start(demo, Counted, { credentials: null });
    const page = await login.person();
    await onPage(page, "/login");
    await signIn(page);
    expect((await login.result).cookies.map((c) => c.name)).toEqual(["session"]);
    expect(runs).toBe(0);
  });

  test("doesn't navigate the person's page after login() ends", async () => {
    let navigations = 0;
    class Stops extends InvoiceApiImpl {
      protected override async login(page: Page) {
        await page.goto("/login");
        page.on("framenavigated", () => navigations++);
      }
    }
    const demo = await demoSetup();
    await expect(start(demo, Stops, { timeoutMs: 700 }).result).rejects.toMatchObject(challenge);
    expect(navigations).toBe(0);
  });

  test("doesn't keep reloading startPath when a page only looks signed in", async () => {
    class Fooled extends InvoiceApiImpl {
      protected override async isLoggedOut(page: Page) {
        const { pathname } = new URL(page.url());
        return pathname !== "/login/challenge" && pathname.startsWith("/login");
      }
    }
    const demo = await demoSetup({ mode: "challenge" });
    const login = start(demo, Fooled);
    let ended = false;
    void login.result.finally(() => (ended = true)).catch(() => {});
    const page = await login.person();
    await onPage(page, "/login/challenge");
    // Nothing should happen, so there is no condition to wait for.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const confirmations = (await demo.stats()).pageLoads.filter((load) => load.path === "/invoices");
    expect(confirmations.length).toBeLessThanOrEqual(1);
    expect(ended).toBe(false);
    await page.close();
    await expect(login.result).rejects.toMatchObject(challenge);
  });

  test("ends when the person closes the page during login()", async () => {
    class Hangs extends InvoiceApiImpl {
      protected override async login() {
        await new Promise<never>(() => {});
      }
    }
    const login = start(await demoSetup(), Hangs);
    await (await login.person()).close();
    await expect(login.result).rejects.toThrow(HumanActionRequiredError);
  });

  test("lets the person type a sent code into the window", async () => {
    let sent = "";
    const demo = await demoSetup({ mode: "sent-code", onCode: (code) => (sent = code) });
    const prompts = { showApproval: async () => {}, askForCode: () => new Promise<never>(() => {}) };
    const login = start(demo, InvoiceApiImpl, { prompts });
    const page = await login.person();
    await onPage(page, "/login/code");
    await page.getByLabel("Message code").fill(sent);
    await page.getByRole("button", { name: "Verify" }).click();
    expect((await login.result).cookies.map((c) => c.name)).toContain("session");
  });

  test("warns why login() failed, without the password", async () => {
    class Changed extends InvoiceApiImpl {
      protected override async login(_page: Page, credentials: Credentials) {
        throw new Error(`no field to take ${credentials.password}`);
      }
    }
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    await expect(start(await demoSetup(), Changed, { timeoutMs: 300 }).result).rejects.toMatchObject(challenge);
    expect(warnings).toHaveBeenCalledTimes(1);
    const text = String(warnings.mock.calls[0]![0]);
    expect(text).toContain("no field to take [redacted]");
    expect(text.includes(demoCredentials.password)).toBe(false);
  });

  test("doesn't warn when the site just needs a person", async () => {
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const demo = await demoSetup({ mode: "challenge" });
    await expect(start(demo, InvoiceApiImpl, { timeoutMs: 1000 }).result).rejects.toMatchObject(challenge);
    expect(warnings).not.toHaveBeenCalled();
  });

  test("gives up when time runs out", async () => {
    const demo = await demoSetup({ mode: "challenge" });
    await expect(start(demo, InvoiceApiImpl, { timeoutMs: 500 }).result).rejects.toMatchObject(challenge);
  });
});

// These open real windows, which Linux can't without a display.
const noDisplay = process.platform === "linux" && !process.env["DISPLAY"];

describe.skipIf(noDisplay)("authenticate({ headed: true })", () => {
  /** The visible browser's first page, once there is one. */
  function visiblePage() {
    const launch = vi.spyOn(chromium, "launch");
    const visible = () => launch.mock.calls.findIndex(([options]) => options?.headless === false);
    return {
      launch,
      browser: async () => (await launch.mock.results[visible()]!.value) as Browser,
      page: () =>
        vi.waitUntil(async () => {
          if (visible() < 0) return undefined;
          return (await launch.mock.results[visible()]!.value as Browser).contexts()[0]?.pages()[0];
        }, { timeout: 15_000 }),
    };
  }

  test("leaves a session that works headlessly, with or without stored credentials", async () => {
    const demo = await demoSetup({ mode: "challenge" });
    const visible = visiblePage();
    const first = await demo.api(InvoiceApiImpl);
    const authenticated = first.authenticate({ headed: true });
    const page = await visible.page();
    await onPage(page, "/login/challenge");
    await press(page);
    await authenticated;
    expect(await first.getInvoices()).toHaveLength(3);
    expect((await demo.stats()).logins).toBe(1);
    await first.close();

    await demo.account.deleteAll();
    await demo.control("reset");
    visible.launch.mockClear();
    const second = await demo.api(InvoiceApiImpl);
    const again = second.authenticate({ headed: true });
    const fresh = await visible.page();
    await onPage(fresh, "/login");
    await signIn(fresh);
    await press(fresh);
    await again;
    expect(await second.getInvoices()).toHaveLength(3);
    expect((await demo.stats()).logins).toBe(1);
  });

  test("leaves no visible browser when the person closes the window", async () => {
    const demo = await demoSetup({ mode: "challenge" });
    const visible = visiblePage();
    const invoices = await demo.api(InvoiceApiImpl);
    const authenticated = invoices.authenticate({ headed: true });
    authenticated.catch(() => {});
    await (await visible.page()).close();
    await expect(authenticated).rejects.toMatchObject(challenge);
    expect((await visible.browser()).isConnected()).toBe(false);
  });

  test("leaves no visible browser when time runs out", async () => {
    const demo = await demoSetup({ mode: "challenge" });
    const visible = visiblePage();
    const invoices = await demo.api(InvoiceApiImpl);
    await expect(invoices.authenticate({ headed: true, timeoutMs: 1000 })).rejects.toMatchObject(challenge);
    expect((await visible.browser()).isConnected()).toBe(false);
  });
});
