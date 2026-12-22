import { chromium } from "playwright";
import { describe, expect, test, vi } from "vitest";
import { InvoiceApiImpl, type Invoice } from "../examples/demo-site/invoice-api.js";
import { HumanActionRequiredError, LempuyangError } from "../src/errors.js";
import type { HumanPrompts } from "../src/human.js";
import { CallAbandonedError, controlOf } from "../src/scoped.js";
import { demoSetup } from "./helpers.js";

const change: Invoice = { id: "INV-002", customer: "Contoso & Sons", amount: 999 };

/** Approval prompts whose reaction a test can change as it goes. */
function watched() {
  const on = { approval: () => {} };
  const prompts: HumanPrompts = { showApproval: async () => on.approval() };
  /** Resolves when the next approval is shown. Answering sooner can beat the login to the page. */
  const shown = () => new Promise<void>((resolve) => (on.approval = () => resolve()));
  return { on, prompts, shown };
}

const never = new AbortController().signal;

describe("abandoning a call", () => {
  test("while it waits for an approval, the method never runs and the login continues", async () => {
    const { api, stats, phone } = await demoSetup({ mode: "approval" });
    const { on, prompts } = watched();
    const invoices = await api(InvoiceApiImpl, { prompts });
    const abort = new AbortController();
    on.approval = () => abort.abort();
    const view = controlOf(invoices).scoped(abort.signal);
    await expect(view.api.updateInvoice(change)).rejects.toBeInstanceOf(CallAbandonedError);
    expect(view.started()).toBe(false);
    await phone("approve");
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await stats()).toMatchObject({ updates: 0, logins: 1, approvalRequests: 1 });
  });

  test("while the check before an unsafe method logs in again, the method never runs", async () => {
    const { api, stats, phone, control } = await demoSetup({ mode: "approval" });
    const { on, prompts } = watched();
    const invoices = await api(InvoiceApiImpl, { prompts });
    const first = invoices.getInvoices();
    await phone("approve");
    await first;
    await control("expire-sessions");

    const abort = new AbortController();
    on.approval = () => abort.abort();
    const view = controlOf(invoices).scoped(abort.signal);
    await expect(view.api.updateInvoice(change)).rejects.toBeInstanceOf(CallAbandonedError);
    await phone("approve");
    await invoices.getInvoices();
    expect(await stats()).toMatchObject({ updates: 0, logins: 2, approvalRequests: 2 });
  });

  test("while its method runs, the call carries on to its end", async () => {
    const { api, stats } = await demoSetup();
    const abort = new AbortController();
    class Watched extends InvoiceApiImpl {
      override async updateInvoice(invoice: Invoice): Promise<void> {
        abort.abort();
        return super.updateInvoice(invoice);
      }
    }
    const view = controlOf(await api(Watched)).scoped(abort.signal);
    await view.api.updateInvoice(change);
    expect(view.started()).toBe(true);
    expect((await stats()).updates).toBe(1);
  });

  test("started() stays false for a method that is safe to repeat", async () => {
    const { api } = await demoSetup();
    const view = controlOf(await api(InvoiceApiImpl)).scoped(never);
    await view.api.getInvoices();
    expect(view.started()).toBe(false);
    await view.api.updateInvoice(change);
    expect(view.started()).toBe(true);
  });

  test("a call abandoned before it starts loads nothing", async () => {
    const { api, stats } = await demoSetup();
    const view = controlOf(await api(InvoiceApiImpl)).scoped(AbortSignal.abort());
    await expect(view.api.getInvoices()).rejects.toBeInstanceOf(CallAbandonedError);
    expect((await stats()).pageLoads).toEqual([]);
  });

  test("abandoned calls cause no unhandled rejection when the approval is then declined", async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", note);
    try {
      const { api, phone } = await demoSetup({ mode: "approval" });
      const { prompts, shown } = watched();
      const invoices = await api(InvoiceApiImpl, { prompts });
      const abort = new AbortController();
      const waiting = shown();
      const control = controlOf(invoices);
      const calls = [
        control.scoped(abort.signal).api.getInvoices(),
        control.scoped(abort.signal).api.updateInvoice(change),
        control.signIn(abort.signal),
      ];
      const results = Promise.allSettled(calls);
      await waiting;
      abort.abort();
      for (const result of await results) {
        expect(result).toMatchObject({ status: "rejected", reason: { name: "CallAbandonedError" } });
      }
      const last = invoices.getInvoices();
      const failed = expect(last).rejects.toBeInstanceOf(HumanActionRequiredError);
      await phone("decline");
      await failed;
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("a call that got its context after being abandoned leaves no page open", async () => {
    const launch = vi.spyOn(chromium, "launch");
    try {
      const { api, phone } = await demoSetup({ mode: "approval" });
      const { on, prompts } = watched();
      const invoices = await api(InvoiceApiImpl, { prompts });
      const abort = new AbortController();
      on.approval = () => abort.abort();
      const view = controlOf(invoices).scoped(abort.signal);
      await expect(view.api.getInvoices()).rejects.toBeInstanceOf(CallAbandonedError);
      await phone("approve");
      await invoices.getInvoices();
      const browser = await launch.mock.results[0]!.value;
      await expect.poll(() => browser.contexts().flatMap((context: any) => context.pages()).length).toBe(0);
      await invoices.close();
    } finally {
      launch.mockRestore();
    }
  });
});

describe("signIn()", () => {
  async function missedApproval() {
    const setup = await demoSetup({ mode: "approval" });
    const { prompts, shown } = watched();
    const invoices = await setup.api(InvoiceApiImpl, { prompts });
    const waiting = shown();
    const call = expect(invoices.getInvoices()).rejects.toBeInstanceOf(HumanActionRequiredError);
    await waiting;
    await setup.phone("decline");
    await call;
    return { ...setup, invoices };
  }

  test("uses the session another program saved, with no new approval", async () => {
    const { api, stats, phone, invoices } = await missedApproval();
    const other = await api(InvoiceApiImpl, { prompts: watched().prompts });
    const theirs = other.getInvoices();
    await phone("approve");
    await theirs;

    await controlOf(invoices).signIn(never);
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect(await stats()).toMatchObject({ logins: 1, approvalRequests: 2 });
  });

  test("logs in once when the saved session is dead, however many ask", async () => {
    const { api, stats, control } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("expire-sessions");
    await Promise.all([controlOf(invoices).signIn(never), controlOf(invoices).signIn(never)]);
    expect((await stats()).logins).toBe(2);
    await invoices.getInvoices();
    expect((await stats()).logins).toBe(2);
  });

  test("checks a saved session that another call is only loading", async () => {
    const { api, stats, control } = await demoSetup();
    await (await api(InvoiceApiImpl)).getInvoices();
    await control("expire-sessions");
    const invoices = await api(InvoiceApiImpl);
    const call = invoices.getInvoices();
    await controlOf(invoices).signIn(never);
    expect((await stats()).logins).toBe(2);
    await call;
  });

  test("joins a login that is already running", async () => {
    const { api, stats, phone } = await demoSetup({ mode: "approval" });
    const { prompts, shown } = watched();
    const invoices = await api(InvoiceApiImpl, { prompts });
    const waiting = shown();
    const call = invoices.getInvoices();
    await waiting;
    const signedIn = controlOf(invoices).signIn(never);
    await phone("approve");
    await Promise.all([call, signedIn]);
    expect(await stats()).toMatchObject({ logins: 1, approvalRequests: 1 });
  });

  test.each([
    ["can't be reached", async (setup: Awaited<ReturnType<typeof demoSetup>>) => setup.site.close()],
    ["answers with an error page", async (setup: Awaited<ReturnType<typeof demoSetup>>) => setup.control("break-next")],
  ])("keeps the earlier block when the site %s", async (_name, spoil) => {
    const setup = await demoSetup({ mode: "approval" });
    const { prompts, shown } = watched();
    const invoices = await setup.api(InvoiceApiImpl, { prompts });
    const first = invoices.getInvoices();
    await setup.phone("approve");
    await first;
    await setup.control("expire-sessions");
    const waiting = shown();
    const missed = expect(invoices.getInvoices()).rejects.toBeInstanceOf(HumanActionRequiredError);
    await waiting;
    await setup.phone("decline");
    await missed;

    await spoil(setup);
    await expect(controlOf(invoices).signIn(never)).rejects.toThrow();
    await expect(invoices.getInvoices()).rejects.toBeInstanceOf(HumanActionRequiredError);
  });
});

test("controlOf() refuses an object that createApi() didn't make", () => {
  expect(() => controlOf({})).toThrow(LempuyangError);
});
