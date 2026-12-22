import type { Page } from "playwright";
import { chromium, type Browser } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { startDemoSite, type DemoSite, type DemoStats } from "../examples/demo-site/server.js";
import type { ApiBase, Credentials, LoginForm } from "../src/api-base.js";
import { LoginFailedError } from "../src/errors.js";
import { LoginHuman } from "../src/human.js";
import { headlessLogin } from "../src/headless-login.js";
import { performLogin, type LoginInput } from "../src/login.js";

let browser: Browser;
let site: DemoSite;
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chromium", headless: true });
});
afterAll(async () => {
  await browser.close();
});
beforeEach(async () => {
  site = await startDemoSite();
});
afterEach(async () => {
  await site.close();
});

const good = { username: "demo", password: "correct-horse" };
const stats = async () => (await (await fetch(`${site.url}/__test/stats`)).json()) as DemoStats;

function input(implementation: new () => ApiBase = InvoiceApiImpl, overrides: Partial<LoginInput> = {}): LoginInput {
  return {
    browser,
    implementation,
    options: { site: "demo", baseURL: site.url, startPath: "/invoices" },
    credentials: good,
    previous: null,
    accountId: "login-test",
    openPage: async (context) => ({ page: await context.newPage(), limited: new Promise<never>(() => {}) }),
    waitForTurn: async () => {},
    ...overrides,
  };
}

const formFor = (page: Page): LoginForm => ({
  url: "/login",
  username: page.getByLabel("Username"),
  password: page.getByLabel("Password"),
  submit: page.getByRole("button", { name: "Sign in" }),
});

async function failure(login: Promise<unknown>): Promise<LoginFailedError> {
  const error = await login.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(LoginFailedError);
  return error as LoginFailedError;
}

describe("performLogin", () => {
  test("gives a state with the session cookie after one login", async () => {
    const state = await performLogin(input());
    expect(state.cookies.map((c) => c.name)).toEqual(["session"]);
    expect((await stats()).logins).toBe(1);
  });

  test("a wrong password is rejected quickly, after one attempt", async () => {
    const started = Date.now();
    const error = await failure(performLogin(input(InvoiceApiImpl, { credentials: { ...good, password: "wrong" } })));
    expect(error.reason).toBe("rejected");
    expect(Date.now() - started).toBeLessThan(10_000);
    expect((await stats()).failedLogins).toBe(1);
  });

  test("without a rejected locator it is rejected after the timeout", async () => {
    class NoRejected extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        await this.headlessLogin(page, credentials, { ...formFor(page), timeoutMs: 1000 });
      }
    }
    const started = Date.now();
    const error = await failure(performLogin(input(NoRejected, { credentials: { ...good, password: "wrong" } })));
    expect(error.reason).toBe("rejected");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
  });

  test("a login that leaves the page signed out is rejected", async () => {
    class DoesNothing extends InvoiceApiImpl {
      protected override async login() {}
    }
    expect((await failure(performLogin(input(DoesNothing)))).reason).toBe("rejected");
  });

  test("a missing username field is an error, not a rejection", async () => {
    class Changed extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        page.setDefaultTimeout(500);
        await this.headlessLogin(page, credentials, { ...formFor(page), username: page.getByLabel("Email") });
      }
    }
    expect((await failure(performLogin(input(Changed)))).reason).toBe("error");
    expect((await stats()).failedLogins).toBe(0);
  });

  test.each(["username", "password"] as const)("a failed fill of the %s doesn't reveal either credential", async (field) => {
    class Disabled extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        page.setDefaultTimeout(500);
        await page.addInitScript((name) => {
          addEventListener("DOMContentLoaded", () => {
            document.querySelector<HTMLInputElement>(`input[name=${name}]`)!.disabled = true;
          });
        }, field);
        await this.headlessLogin(page, credentials, formFor(page));
      }
    }
    const credentials = { username: "user-7f3a9", password: 'pw "zq" 81&x' };
    const error = await failure(performLogin(input(Disabled, { credentials })));
    expect(error.reason).toBe("error");
    expect(error.cause).toBeUndefined();
    const text = `${error.message}\n${error.stack}`;
    expect(text.includes("[redacted]")).toBe(true);
    for (const secret of [credentials.username, credentials.password, JSON.stringify(credentials.password).slice(1, -1)]) {
      expect(text.includes(secret)).toBe(false);
    }
  });

  test("a previous state that is still signed in submits no form", async () => {
    const previous = await performLogin(input());
    const state = await performLogin(input(InvoiceApiImpl, { previous }));
    expect(state.cookies.map((c) => c.name)).toEqual(["session"]);
    expect((await stats()).logins).toBe(1);
    expect((await stats()).pageLoads.filter((load) => load.method === "POST")).toHaveLength(1);
  });

  test.each([
    [undefined, []],
    [["localhost"], ["localhost"]],
  ])("with sessionHosts %j, data kept for localhost is %j", async (sessionHosts, expected) => {
    class Visits extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        await page.goto(`http://localhost:${site.port}/__test/foreign`);
        await super.login(page, credentials);
      }
    }
    const options = { site: "demo", baseURL: site.url, startPath: "/invoices", ...(sessionHosts && { sessionHosts }) };
    const state = await performLogin(input(Visits, { options }));
    expect(state.cookies.filter((c) => c.domain === "localhost").map((c) => c.domain)).toEqual(expected);
    expect(state.origins.map((o) => new URL(o.origin).hostname)).toEqual(expected);
    expect(state.cookies.some((c) => c.name === "session")).toBe(true);
  });
});

describe("headlessLogin", () => {
  test("fills a username on a first screen and presses next", async () => {
    const html = `<label>Username <input id=u></label><button id=n>Next</button><div id=second hidden>
      <label>Password <input id=p type=password></label><button id=s>Sign in</button></div>
      <script>n.onclick = () => { second.hidden = false; };
      s.onclick = () => { if (u.value === "demo" && p.value === "correct-horse") document.title = "in"; };</script>`;
    const page = await browser.newPage();
    const isLoggedOut = async () => (await page.title()) !== "in";
    await headlessLogin(
      page,
      good,
      { ...formFor(page), url: `data:text/html,${encodeURIComponent(html)}`, next: page.getByRole("button", { name: "Next" }), timeoutMs: 2000 },
      new LoginHuman({ site: "demo", account: "default", isLoggedOut }),
      isLoggedOut,
    );
    expect(await page.title()).toBe("in");
    await page.close();
  });
});

describe("headlessLogin with two steps", () => {
  test("waits for an approval, then fills in a code", async () => {
    const html = `<label>Username <input id=u></label><label>Password <input id=p type=password></label>
      <button id=s>Sign in</button><p id=wait hidden>Approve on your phone</p>
      <div id=second hidden><label>Code <input id=c></label><button id=v>Verify</button></div>
      <script>s.onclick = () => { wait.hidden = false;
        setTimeout(() => { wait.hidden = true; second.hidden = false; }, 1500); };
      v.onclick = () => { if (c.value === "123456") document.title = "in"; };</script>`;
    const page = await browser.newPage();
    const isLoggedOut = async () => (await page.title()) !== "in";
    let shown = 0;
    const human = new LoginHuman({
      site: "demo",
      account: "default",
      prompts: { showApproval: async () => void shown++ },
      isLoggedOut,
    });
    await headlessLogin(
      page,
      { ...good, totp: async () => "123456" },
      {
        ...formFor(page),
        url: `data:text/html,${encodeURIComponent(html)}`,
        approval: page.getByText("Approve on your phone"),
        totp: { code: page.getByLabel("Code"), submit: page.getByRole("button", { name: "Verify" }) },
        timeoutMs: 2000,
      },
      human,
      isLoggedOut,
    );
    expect(shown).toBe(1);
    expect(await page.title()).toBe("in");
    await page.close();
  });
});

describe("headlessLogin with a code that sends itself", () => {
  test("isn't rejected when the button is gone before it can be pressed", async () => {
    const html = `<label>Username <input id=u></label><label>Password <input id=p type=password></label>
      <button id=s>Sign in</button><div id=second hidden><label>Code <input id=c></label><button id=v>Verify</button></div>
      <script>s.onclick = () => { second.hidden = false; };
      c.oninput = () => { if (c.value === "123456") { second.remove(); document.title = "in"; } };</script>`;
    const page = await browser.newPage();
    const isLoggedOut = async () => (await page.title()) !== "in";
    await headlessLogin(
      page,
      { ...good, totp: async () => "123456" },
      {
        ...formFor(page),
        url: `data:text/html,${encodeURIComponent(html)}`,
        totp: { code: page.getByLabel("Code"), submit: page.getByRole("button", { name: "Verify" }) },
        timeoutMs: 3000,
      },
      new LoginHuman({ site: "demo", account: "default", isLoggedOut }),
      isLoggedOut,
    );
    expect(await page.title()).toBe("in");
    await page.close();
  });
});
