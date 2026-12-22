import type { Page } from "playwright";
import { chromium } from "playwright";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { InvoiceApiImpl, type InvoiceApi } from "../examples/demo-site/invoice-api.js";
import type { DemoMode } from "../examples/demo-site/server.js";
import type { Credentials } from "../src/api-base.js";
import { describeTools } from "../src/mcp/describe-tools.js";
import { mcpPrompts } from "../src/mcp/prompts.js";
import { demoCredentials, demoSetup, mcpClient } from "./helpers.js";

const APPROVE_PHONE =
  "The website wants the user to approve this sign-in on their phone. Ask them to approve it and tell you when they have. Then call the tool again. The request is still waiting, so don't call sign_in.";
const NOT_APPROVED =
  "The sign-in wasn't approved in time, or was declined. Ask the user whether to try again. If they agree, call sign_in.";
const NEEDS_CODE =
  "The website wants a sign-in code. Don't ask the user for it. They must sign in with a program that can ask for the code. When they have, call sign_in.";
const NEEDS_PERSON =
  "The website wants something only a person at a browser can do. The user must complete it with a visible sign-in from their own script. When they have, call sign_in.";
const COMMAND = "`lempuyang credentials set demo --account default`";
const NO_CREDENTIALS = `No credentials are stored for this website. Ask the user to run this in a terminal: ${COMMAND}. Then call the tool again.`;
const REFUSED = `The website refused the stored credentials. Ask the user to run this in a terminal: ${COMMAND}. When they have, call sign_in.`;

const tools = describeTools<InvoiceApi>()({
  list_invoices: {
    description: "List all invoices.",
    effect: "reads",
    input: z.object({}),
    call: (api) => api.getInvoices(),
  },
  update_invoice: {
    description: "Change the amount of an invoice.",
    effect: "changes",
    input: z.object({ id: z.string(), amount: z.number() }),
    call: (api, { id, amount }) => api.updateInvoice({ id, amount }),
  },
});

async function served(mode?: DemoMode, implementation = InvoiceApiImpl) {
  const setup = await demoSetup(mode ? { mode } : {});
  const invoices = await setup.api(implementation, { prompts: mcpPrompts() });
  const mcp = await mcpClient<InvoiceApi>(invoices, tools, { allowChanges: true });
  const approvals = () => mcp.log.filter((line) => line.startsWith("Approval requested")).length;
  /** Answering sooner can beat the login to the approval page. */
  const answerPhone = async (answer: "approve" | "decline", shown = 1) => {
    await expect.poll(approvals, { timeout: 20_000 }).toBe(shown);
    await setup.phone(answer);
  };
  return { ...setup, ...mcp, invoices, answerPhone };
}

async function timed<T>(work: Promise<T>): Promise<[T, number]> {
  const start = Date.now();
  return [await work, Date.now() - start];
}

const answer = (text: string) => ({ isError: true, texts: [text] });

describe("phone approval", () => {
  test("tools answer before it, with one request, and work after it", async () => {
    const { call, stats, answerPhone } = await served("approval");
    const [first, firstMs] = await timed(call("list_invoices"));
    expect(first).toMatchObject(answer(APPROVE_PHONE));
    expect(firstMs).toBeLessThan(10_000);
    expect((await stats()).approvalRequests).toBe(1);

    const [second, secondMs] = await timed(call("list_invoices"));
    expect(second).toMatchObject(answer(APPROVE_PHONE));
    expect(secondMs).toBeLessThan(10_000);

    await answerPhone("approve");
    expect((await call("list_invoices")).isError).toBe(false);
    expect(await stats()).toMatchObject({ approvalRequests: 1, logins: 1 });
  });

  test("approving during a waiting call makes that call answer", async () => {
    const { call, stats, answerPhone } = await served("approval");
    await call("list_invoices");
    const waiting = call("list_invoices");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await answerPhone("approve");
    expect((await waiting).isError).toBe(false);
    expect((await stats()).approvalRequests).toBe(1);
  });

  test("a change that was told to wait for approval happens once", async () => {
    const { call, stats, answerPhone } = await served("approval");
    const change = () => call("update_invoice", { id: "INV-001", amount: 5 });
    expect(await change()).toMatchObject(answer(APPROVE_PHONE));
    await answerPhone("approve");
    expect((await change()).texts).toEqual(["Done."]);
    expect((await stats()).updates).toBe(1);
  });

  test("parallel calls all answer, with one request", async () => {
    const { call, stats } = await served("approval");
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => call("list_invoices")));
    for (const result of results) expect(result).toMatchObject(answer(APPROVE_PHONE));
    expect((await stats()).approvalRequests).toBe(1);
  });

  test("after a declined request only sign_in sends another, however often it is called", async () => {
    const { call, stats, invoices, answerPhone } = await served("approval");
    await call("list_invoices");
    const login = invoices.getInvoices().catch(() => {});
    await answerPhone("decline");
    await login;
    for (let i = 0; i < 3; i++) expect(await call("list_invoices")).toMatchObject(answer(NOT_APPROVED));
    expect((await stats()).approvalRequests).toBe(1);

    for (const result of await Promise.all([call("sign_in"), call("sign_in")])) {
      expect(result).toMatchObject(answer(APPROVE_PHONE));
    }
    expect(await call("sign_in")).toMatchObject(answer(APPROVE_PHONE));
    expect((await stats()).approvalRequests).toBe(2);
    await answerPhone("approve", 2);
    expect(await call("sign_in")).toMatchObject({ isError: false, texts: ["Signed in."] });
    expect((await stats()).approvalRequests).toBe(2);
  });

  test("sign_in uses the session of another program without a new request", async () => {
    const { api, call, stats, phone, answerPhone } = await served("approval");
    await call("list_invoices");
    await answerPhone("decline");
    await expect.poll(async () => (await call("list_invoices")).text, { timeout: 20_000 }).toBe(NOT_APPROVED);

    const other = await api(InvoiceApiImpl, { prompts: { showApproval: async () => {} } });
    const theirs = other.getInvoices();
    await phone("approve");
    await theirs;
    expect(await call("sign_in")).toMatchObject({ isError: false, texts: ["Signed in."] });
    expect((await stats()).approvalRequests).toBe(2);
  });

  test("a message from login() goes to the log and not to the assistant", async () => {
    class Numbered extends InvoiceApiImpl {
      protected override async login(page: Page, credentials: Credentials): Promise<void> {
        await page.goto("/login");
        await page.getByLabel("Username").fill(credentials.username);
        await page.getByLabel("Password").fill(credentials.password);
        await page.getByRole("button", { name: "Sign in" }).click();
        await page.getByText("Approve this sign-in on your phone").waitFor();
        await this.human.waitForApproval("Pick the number 42");
      }
    }
    const { call, log, answerPhone } = await served("approval", Numbered);
    const first = await call("list_invoices");
    expect(first).toMatchObject(answer(APPROVE_PHONE));
    expect(log.join("\n")).toContain("Pick the number 42");
    await answerPhone("approve");
  });
});

describe("what a person has to do", () => {
  test.each([
    ["sent-code", NEEDS_CODE],
    ["challenge", NEEDS_PERSON],
  ] as const)("%s is explained, and no window opens", async (mode, text) => {
    const launch = vi.spyOn(chromium, "launch");
    try {
      const { call } = await served(mode);
      expect(await call("list_invoices")).toMatchObject(answer(text));
      expect(await call("sign_in")).toMatchObject(answer(text));
      expect(launch).toHaveBeenCalled();
      expect(launch.mock.calls.every(([options]) => options?.headless === true)).toBe(true);
    } finally {
      launch.mockRestore();
    }
  });

  test("missing credentials name the command", async () => {
    const { call, account } = await served();
    await account.deleteAll();
    expect(await call("list_invoices")).toMatchObject(answer(NO_CREDENTIALS));
  });

  test("refused credentials name the command, and sign_in works once they are right", async () => {
    const { call, account, stats } = await served();
    await account.setCredentials({ ...demoCredentials, password: "wrong" });
    expect(await call("list_invoices")).toMatchObject(answer(REFUSED));
    expect(await call("list_invoices")).toMatchObject(answer(REFUSED));
    expect((await stats()).failedLogins).toBe(1);
    await account.setCredentials(demoCredentials);
    expect(await call("sign_in")).toMatchObject({ isError: false, texts: ["Signed in."] });
    expect((await call("list_invoices")).isError).toBe(false);
  });

  test("a login that fails for another reason points to the error output", async () => {
    class Broken extends InvoiceApiImpl {
      protected override async login(): Promise<void> {
        throw new Error("PAGE TEXT");
      }
    }
    const { call, log } = await served(undefined, Broken);
    expect(await call("list_invoices")).toMatchObject(
      answer("Signing in failed. The details are in this server's error output, for the user."),
    );
    expect(log.join("\n")).toContain("PAGE TEXT");
  });

  test("a rate limit during sign_in says when to come back", async () => {
    const { call, control } = await served();
    await control("limit-requests?retryAfter=120");
    expect((await call("sign_in")).text).toMatch(/^The website asked for fewer requests\. .*Z\.$/);
  });
});

test("sign_in is offered, and labeled as changing nothing destructive", async () => {
  const { client } = await served();
  const signIn = (await client.listTools()).tools.find((tool) => tool.name === "sign_in");
  expect(signIn?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  expect(signIn?.description).toBe(
    "Sign in to the website again after a sign-in failed. Ask the user first, because this can send a request to their phone. Never ask the user for a password or a code.",
  );
});
