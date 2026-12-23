import { describe, expect, test } from "vitest";
import { z } from "zod";
import { InvoiceApiImpl, type InvoiceApi } from "../examples/demo-site/invoice-api.js";
import { ManualSignInError } from "../src/errors.js";
import { describeTools } from "../src/mcp/describe-tools.js";
import { mcpPrompts } from "../src/mcp/prompts.js";
import { demoSetup, mcpClient } from "./helpers.js";

const manualSignIn = "npm run sign-in";

const tools = describeTools<InvoiceApi>()({
  list_invoices: {
    description: "List all invoices.",
    effect: "reads",
    input: z.object({}),
    call: (api) => api.getInvoices(),
  },
});

async function setup() {
  const demo = await demoSetup();
  /** The user signing in, in another program. */
  const byHand = async () => {
    const other = await demo.api(InvoiceApiImpl);
    await other.authenticate();
    await other.close();
  };
  return { ...demo, byHand };
}

describe("manualSignIn", () => {
  test("a call with no session asks for the command and submits nothing", async () => {
    const { api, account, stats } = await setup();
    const invoices = await api(InvoiceApiImpl, { manualSignIn });
    await expect(invoices.getInvoices()).rejects.toThrow(ManualSignInError);
    await expect(invoices.authenticate()).rejects.toThrow(manualSignIn);
    expect(await stats()).toMatchObject({ logins: 0, failedLogins: 0 });
    await account.deleteAll();
    await expect(invoices.getInvoices()).rejects.toThrow(ManualSignInError);
  });

  test("a session saved by another program is used, also after one asked", async () => {
    const { api, byHand, stats } = await setup();
    const invoices = await api(InvoiceApiImpl, { manualSignIn });
    await expect(invoices.getInvoices()).rejects.toThrow(ManualSignInError);
    await byHand();
    expect(await invoices.getInvoices()).toHaveLength(3);
    expect((await stats()).logins).toBe(1);
  });

  test("an ended session isn't signed in again, and sign_in picks up a new one", async () => {
    const { api, byHand, control, stats } = await setup();
    await byHand();
    const invoices = await api(InvoiceApiImpl, { manualSignIn, prompts: mcpPrompts() });
    const { call } = await mcpClient<InvoiceApi>(invoices, tools);
    expect((await call("list_invoices")).isError).toBe(false);

    await control("expire-sessions");
    const asked = {
      isError: true,
      texts: ["Ask the user to run `npm run sign-in` in a terminal. When they have, call sign_in."],
    };
    expect(await call("list_invoices")).toMatchObject(asked);
    expect(await call("sign_in")).toMatchObject(asked);
    expect((await stats()).logins).toBe(1);

    await byHand();
    expect((await call("sign_in")).isError).toBe(false);
    expect((await call("list_invoices")).isError).toBe(false);
    expect((await stats()).logins).toBe(2);
  });

  test("a visible window still signs in", async () => {
    const { api } = await setup();
    const invoices = await api(InvoiceApiImpl, { manualSignIn });
    await invoices.authenticate({ headed: true });
    expect(await invoices.getInvoices()).toHaveLength(3);
  });
});
