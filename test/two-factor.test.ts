import type { Page } from "playwright";
import { describe, expect, test } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { DEMO_SEED } from "../examples/demo-site/server.js";
import type { Credentials } from "../src/api-base.js";
import { HumanActionRequiredError, LempuyangError, LoginFailedError } from "../src/errors.js";
import type { HumanPrompts } from "../src/human.js";
import { demoCredentials, demoSetup } from "./helpers.js";

const never = new Promise<never>(() => {});

/** Prompts that record what was asked, and by default never answer. */
function prompts(answers: Partial<HumanPrompts> = {}) {
  const shown: string[] = [];
  const asked: string[] = [];
  const made: HumanPrompts = {
    async showApproval(request) {
      shown.push(request.message);
      await answers.showApproval?.(request);
    },
    async askForCode(request) {
      asked.push(request.message);
      return answers.askForCode ? answers.askForCode(request) : never;
    },
  };
  return { prompts: made, shown, asked };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error as Error,
  );
const needing = (need: string) => ({ name: "HumanActionRequiredError", need });
const rejected = { name: "LoginFailedError", reason: "rejected" };
const passwords = (stats: { pageLoads: { method: string; path: string }[] }) =>
  stats.pageLoads.filter((load) => load.method === "POST" && load.path === "/login").length;

describe("authenticator codes", () => {
  test("a stored seed signs in without asking anything", async () => {
    const { api, stats } = await demoSetup({ mode: "totp", storeSeed: true });
    const user = prompts();
    const invoices = await api(InvoiceApiImpl, { prompts: user.prompts });
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect([...user.shown, ...user.asked]).toEqual([]);
    expect((await stats()).logins).toBe(1);
  });

  test("without a seed a code is needed", async () => {
    const { api, stats } = await demoSetup({ mode: "totp" });
    const invoices = await api(InvoiceApiImpl, { prompts: prompts().prompts });
    await expect(invoices.getInvoices()).rejects.toMatchObject(needing("code"));
    expect((await stats()).logins).toBe(0);
  });

  test("two logins within one period use different codes", async () => {
    const seed = `otpauth://totp/Demo:demo?secret=${DEMO_SEED}&period=5`;
    const { api, stats, control } = await demoSetup({ mode: "totp", seed, storeSeed: true });
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-sessions");
    await invoices.getInvoices();
    expect(await stats()).toMatchObject({ logins: 2, failedLogins: 0 });
  });

  test("a wrong seed is refused once, with no second code", async () => {
    const { api, stats, account } = await demoSetup({ mode: "totp" });
    const totp = { secret: "AAAAAAAAAAAAAAAA", digits: 6, period: 30, algorithm: "SHA1" as const };
    await account.setCredentials({ ...demoCredentials, totp });
    const invoices = await api(InvoiceApiImpl);
    await expect(invoices.getInvoices()).rejects.toMatchObject(rejected);
    await expect(invoices.getInvoices()).rejects.toMatchObject(rejected);
    expect(await stats()).toMatchObject({ failedLogins: 1, logins: 0 });
  });
});

describe("phone approval", () => {
  test("an approved request signs in", async () => {
    const { api, stats, phone } = await demoSetup({ mode: "approval" });
    const user = prompts({ showApproval: () => phone("approve") });
    const invoices = await api(InvoiceApiImpl, { prompts: user.prompts });
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(user.shown).toHaveLength(1);
    expect(await stats()).toMatchObject({ logins: 1, approvalRequests: 1 });
  });

  test("a declined request needs an approval", async () => {
    const { api, stats, phone } = await demoSetup({ mode: "approval" });
    const user = prompts({ showApproval: () => phone("decline") });
    const invoices = await api(InvoiceApiImpl, { prompts: user.prompts });
    await expect(invoices.getInvoices()).rejects.toMatchObject(needing("approval"));
    expect((await stats()).logins).toBe(0);
  });

  test("a missed request isn't repeated until authenticate()", async () => {
    const { api, stats } = await demoSetup({ mode: "approval" });
    const invoices = await api(InvoiceApiImpl, { prompts: prompts().prompts });
    await expect(invoices.authenticate({ timeoutMs: 1500 })).rejects.toMatchObject(needing("approval"));
    for (let call = 0; call < 10; call++) {
      const error = await failure(invoices.getInvoices());
      expect(error).toBeInstanceOf(HumanActionRequiredError);
    }
    expect((await stats()).approvalRequests).toBe(1);
    await expect(invoices.authenticate({ timeoutMs: 1500 })).rejects.toMatchObject(needing("approval"));
    expect((await stats()).approvalRequests).toBe(2);
  });

  test("ten parallel first calls cause one request", async () => {
    const { api, stats, phone } = await demoSetup({ mode: "approval" });
    const invoices = await api(InvoiceApiImpl, { prompts: prompts({ showApproval: () => phone("approve") }).prompts });
    const results = await Promise.all(Array.from({ length: 10 }, () => invoices.getInvoices()));
    expect(results.map((r) => r.length)).toEqual(Array(10).fill(3));
    expect((await stats()).approvalRequests).toBe(1);
  });
});

describe("a code by message", () => {
  async function setup(answer: (sent: string) => string | null) {
    let sent = "";
    const demo = await demoSetup({ mode: "sent-code", onCode: (code) => (sent = code) });
    const user = prompts({ askForCode: async () => answer(sent) });
    return { ...demo, user, invoices: await demo.api(InvoiceApiImpl, { prompts: user.prompts }) };
  }

  test("is asked for once and works", async () => {
    const { invoices, user, stats } = await setup((sent) => sent);
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(user.asked).toHaveLength(1);
    expect((await stats()).logins).toBe(1);
  });

  test("can be cancelled", async () => {
    const { invoices } = await setup(() => null);
    await expect(invoices.getInvoices()).rejects.toMatchObject(needing("code"));
  });

  test("that is wrong is rejected", async () => {
    const { invoices, user, stats } = await setup((sent) => (sent === "000000" ? "111111" : "000000"));
    await expect(invoices.getInvoices()).rejects.toMatchObject(rejected);
    expect(user.asked).toHaveLength(1);
    expect((await stats()).failedLogins).toBe(1);
  });

  test("close() during an unanswered question finishes after the time limit", async () => {
    const demo = await demoSetup({ mode: "sent-code" });
    let asked!: () => void;
    const question = new Promise<void>((resolve) => (asked = resolve));
    const user = prompts({ askForCode: () => (asked(), never) });
    const invoices = await demo.api(InvoiceApiImpl, { prompts: user.prompts });
    const login = failure(invoices.authenticate({ timeoutMs: 1500 }));
    await question;
    await invoices.close();
    expect(await login).toMatchObject(needing("code"));
  });
});

describe("without prompts", () => {
  test.each([
    ["approval", "approval"],
    ["sent-code", "code"],
    ["challenge", "challenge"],
  ] as const)("%s mode needs %s", async (mode, need) => {
    const { api, stats } = await demoSetup({ mode });
    const invoices = await api(InvoiceApiImpl);
    await expect(invoices.getInvoices()).rejects.toMatchObject(needing(need));
    await expect(invoices.getInvoices()).rejects.toMatchObject(needing(need));
    expect(passwords(await stats())).toBe(1);
  });
});

describe("what login() sees and throws", () => {
  test("a popup on another host signs in, and its data isn't saved", async () => {
    class PopupLogin extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        await page.goto("/login");
        const opened = page.waitForEvent("popup");
        await page.getByRole("button", { name: "Company login" }).click();
        const popup = await opened;
        await popup.getByLabel("Username").fill(credentials.username);
        await popup.getByLabel("Password").fill(credentials.password);
        await popup.getByRole("button", { name: "Sign in" }).click();
        await page.waitForURL("**/invoices");
      }
    }
    const { api, stats, account } = await demoSetup({ mode: "popup" });
    const invoices = await api(PopupLogin);
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(1);
    const state = (await account.loadSession())!;
    expect(state.cookies.map((c) => c.domain)).toEqual(["127.0.0.1"]);
    expect(state.origins.filter((o) => new URL(o.origin).hostname === "localhost")).toEqual([]);
  });

  test("an author's HumanActionRequiredError keeps its need, is cleaned and blocks later calls", async () => {
    let runs = 0;
    let code = "";
    class NeedsSomeone extends InvoiceApiImpl {
      protected override async login(_page: Page, credentials: Credentials) {
        runs++;
        code = await credentials.totp!();
        throw new HumanActionRequiredError("challenge", `stuck with ${code} and ${credentials.password}`);
      }
    }
    const { api } = await demoSetup({ storeSeed: true });
    const invoices = await api(NeedsSomeone);
    for (let call = 0; call < 2; call++) {
      const error = await failure(invoices.getInvoices());
      expect(error).toMatchObject(needing("challenge"));
      const text = `${error.message}\n${error.stack}`;
      expect(text.includes("[redacted]")).toBe(true);
      expect(text.includes(code)).toBe(false);
      expect(text.includes(demoCredentials.password)).toBe(false);
    }
    expect(runs).toBe(1);
  });

  test("an error with a code or the seed in it is cleaned", async () => {
    let code = "";
    class Leaks extends InvoiceApiImpl {
      protected override async login(_page: Page, credentials: Credentials) {
        code = await credentials.totp!();
        expect(Object.keys(credentials).sort()).toEqual(["password", "totp", "username"]);
        throw new Error(`typed ${code} from ${DEMO_SEED}`);
      }
    }
    const { api } = await demoSetup({ storeSeed: true });
    const error = await failure((await api(Leaks)).getInvoices());
    expect(error).toBeInstanceOf(LoginFailedError);
    const text = `${error.message}\n${error.stack}`;
    expect(text.includes(code)).toBe(false);
    expect(text.includes(DEMO_SEED)).toBe(false);
  });

  test("without a seed there is no totp()", async () => {
    let keys: string[] = [];
    class Looks extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials) {
        keys = Object.keys(credentials);
        await super.login(page, credentials);
      }
    }
    const { api } = await demoSetup();
    await (await api(Looks)).getInvoices();
    expect(keys.sort()).toEqual(["password", "username"]);
  });

  test("this.human and headlessLogin() exist only inside login()", async () => {
    class Impatient extends InvoiceApiImpl {
      async ask() {
        return this.human.askForCode("now");
      }
      async again() {
        await this.headlessLogin(this.page, demoCredentials, {
          url: "/login",
          username: this.page.getByLabel("Username"),
          password: this.page.getByLabel("Password"),
          submit: this.page.getByRole("button"),
        });
      }
    }
    const { api } = await demoSetup();
    const invoices = await api(Impatient);
    for (const call of [() => invoices.ask(), () => invoices.again()]) {
      const error = await failure(call());
      expect(error).toBeInstanceOf(LempuyangError);
      expect(error.message).toContain("only inside login()");
    }
  });
});
