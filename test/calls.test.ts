import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { describe, expect, test, vi } from "vitest";
import { InvoiceApiImpl, type Invoice } from "../examples/demo-site/invoice-api.js";
import { CredentialsMissingError, LempuyangError, LoginFailedError, SessionExpiredError } from "../src/errors.js";
import { replaySafe } from "../src/replay-safe.js";
import { demoCredentials, demoSetup } from "./helpers.js";

const invoice: Invoice = { id: "INV-002", customer: "", amount: 42 };

class Probe extends InvoiceApiImpl {
  @replaySafe
  async pages(): Promise<[Page, Page]> {
    await this.page.goto("/invoices");
    return [this.page, await this.inner()];
  }

  async inner(): Promise<Page> {
    return this.page;
  }

  @replaySafe
  async fail(error: Error): Promise<void> {
    await this.page.goto("/invoices");
    throw error;
  }

  @replaySafe
  async checked(): Promise<void> {
    const response = await this.page.goto("/invoices");
    if (!response!.ok()) throw new Error(`status ${response!.status()}`);
  }

  @replaySafe
  async killBrowser(): Promise<void> {
    await this.page.goto("/invoices");
    await this.context.browser()!.close();
  }
}

const sessionExists = (folder: string) => stat(path.join(folder, "session.bin")).then((s) => s.isFile(), () => false);

describe("login", () => {
  test("a running API doesn't save a session again after it was deleted", async () => {
    const { api, account } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await account.deleteSession();
    await invoices.getInvoices();
    expect(await sessionExists(account.folder)).toBe(false);
  });

  test("the first call logs in once", async () => {
    const { api, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    expect((await invoices.getInvoices()).map((i) => i.id)).toEqual(["INV-001", "INV-002", "INV-003"]);
    expect((await stats()).logins).toBe(1);
  });

  test("ten parallel first calls log in once", async () => {
    const { api, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    const results = await Promise.all(Array.from({ length: 10 }, () => invoices.getInvoices()));
    expect(results.every((r) => r.length === 3)).toBe(true);
    expect((await stats()).logins).toBe(1);
  });

  test("a second createApi() reuses the saved session", async () => {
    const { api, stats } = await demoSetup();
    const first = await api(InvoiceApiImpl);
    await first.getInvoices();
    await first.close();
    const second = await api(InvoiceApiImpl);
    expect(await second.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(1);
  });

  test("missing credentials fail without loading a page", async () => {
    const { api, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl, { account: "nobody" });
    await expect(invoices.getInvoices()).rejects.toThrow(CredentialsMissingError);
    expect((await stats()).pageLoads).toEqual([]);
  });

  test("a wrong password is tried once until authenticate()", async () => {
    const { api, account, stats } = await demoSetup();
    await account.setCredentials({ username: "demo", password: "wrong" });
    const invoices = await api(InvoiceApiImpl);
    for (let call = 0; call < 2; call++) {
      await expect(invoices.getInvoices()).rejects.toMatchObject({ name: "LoginFailedError", reason: "rejected" });
    }
    expect((await stats()).failedLogins).toBe(1);

    await expect(invoices.authenticate()).rejects.toThrow(LoginFailedError);
    expect((await stats()).failedLogins).toBe(2);

    await account.setCredentials(demoCredentials);
    await invoices.authenticate();
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(1);
  });

  test("an unreachable site is an error, not a rejection", async () => {
    const { api, site } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await site.close();
    await expect(invoices.getInvoices()).rejects.toMatchObject({ name: "LoginFailedError", reason: "error" });
  });
});

describe("expiry", () => {
  test("causes one login and one repeat of a replay-safe method", async () => {
    const { api, control, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-sessions");
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(2);
  });

  test("found by ten parallel calls causes one login", async () => {
    const { api, control, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-sessions");
    const results = await Promise.all(Array.from({ length: 10 }, () => invoices.getInvoices()));
    // getInvoices() returns [] on the login page, so this also shows that such a result is never returned.
    expect(results.every((r) => r.length === 3)).toBe(true);
    expect((await stats()).logins).toBe(2);
  });

  test("an update after an overnight expiry works and is sent once", async () => {
    const { api, control, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-sessions");
    await invoices.updateInvoice(invoice);
    expect(await stats()).toMatchObject({ logins: 2, updates: 1 });
  });

  test("during an update throws and doesn't repeat it; the next call logs in", async () => {
    const { api, control, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-during-next-update");
    const error = await invoices.updateInvoice(invoice).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionExpiredError);
    expect((error as SessionExpiredError).mayHavePartlyCompleted).toBe(true);
    expect((await stats()).updates).toBe(1);
    await invoices.getInvoices();
    expect((await stats()).logins).toBe(2);
  });

  test("again after the repeat throws SessionExpiredError", async () => {
    const { api, control, stats } = await demoSetup();
    class AlwaysExpired extends InvoiceApiImpl {
      @replaySafe
      async signOutAndLoad() {
        await control("expire-sessions");
        await this.page.goto("/invoices");
      }
    }
    const invoices = await api(AlwaysExpired);
    await expect(invoices.signOutAndLoad()).rejects.toMatchObject({
      name: "SessionExpiredError",
      mayHavePartlyCompleted: false,
    });
    expect((await stats()).logins).toBe(2);
  });
});

describe("calls", () => {
  test("parallel calls get different pages, an internal call the same one", async () => {
    const { api } = await demoSetup();
    const probe = await api(Probe);
    const [first, second] = await Promise.all([probe.pages(), probe.pages()]);
    expect(first[0] === first[1]).toBe(true);
    expect(first[0] === second[0]).toBe(false);
    expect(first[0].isClosed()).toBe(true);
  });

  test("a method's own error reaches the caller unchanged", async () => {
    const { api, stats } = await demoSetup();
    const probe = await api(Probe);
    const own = new Error("own");
    await expect(probe.fail(own)).rejects.toBe(own);
    expect((await stats()).logins).toBe(1);
  });

  test("a server error keeps the session and isn't treated as expiry", async () => {
    const { api, account, control, stats } = await demoSetup();
    const probe = await api(Probe);
    await probe.checked();
    await control("break-next?status=500");
    await expect(probe.checked()).rejects.toThrow("status 500");
    expect((await stats()).logins).toBe(1);
    expect(await sessionExists(account.folder)).toBe(true);
  });

  test("a new browser is started after a crash, without a new login", async () => {
    const { api, stats } = await demoSetup();
    const probe = await api(Probe);
    // Saving from the dead browser fails, which is only a warning.
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    await probe.killBrowser();
    expect(await probe.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(1);
    warned.mockRestore();
  });

  test("a failed save after a successful update only warns", async () => {
    const { api, account, stats } = await demoSetup();
    const sessionFile = path.join(account.folder, "session.bin");
    class Blocked extends InvoiceApiImpl {
      override async updateInvoice(changed: Invoice) {
        await super.updateInvoice(changed);
        await rm(sessionFile);
        await mkdir(sessionFile);
        await writeFile(path.join(sessionFile, "occupant"), "");
      }
    }
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const invoices = await api(Blocked);
    await invoices.getInvoices();
    await invoices.updateInvoice(invoice);
    expect((await stats()).updates).toBe(1);
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });
});

describe("close", () => {
  test("waits for running calls, refuses later ones and can be repeated", async () => {
    const { api } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    let finished = false;
    const running = invoices.getInvoices().finally(() => (finished = true));
    await invoices.close();
    expect(finished).toBe(true);
    expect(await running).toHaveLength(3);
    await expect(invoices.getInvoices()).rejects.toThrow(LempuyangError);
    await expect(invoices.authenticate()).rejects.toThrow(LempuyangError);
    await invoices.close();
  });

  test("without any call never starts a browser", async () => {
    const launch = vi.spyOn(chromium, "launch");
    const { api } = await demoSetup();
    await (await api(InvoiceApiImpl)).close();
    expect(launch).not.toHaveBeenCalled();
    launch.mockRestore();
  });
});
