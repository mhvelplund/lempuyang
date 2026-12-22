// A demo MCP server as a child process: node mcp-child.js <site> <data folder> <scenario> [browser marker]
import { appendFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { z } from "zod";
import { InvoiceApiImpl, type InvoiceApi } from "../../examples/demo-site/invoice-api.js";
import { createApiWith } from "../../src/create-api.js";
import { describeTools, mcpPrompts, serveMcp } from "../../src/mcp/index.js";
import { replaySafe } from "../../src/replay-safe.js";
import { AccountStore } from "../../src/store/account.js";
import { MemorySecrets } from "../memory-secrets.js";

const [baseURL, dataRoot, scenario, marker] = process.argv.slice(2) as [string, string, string, string?];

class Scenario extends InvoiceApiImpl {
  /** Keeps every cookie value, so that a test can look for them in the output. */
  protected override async isLoggedOut(page: Page): Promise<boolean> {
    for (const { value } of await page.context().cookies()) {
      appendFileSync(path.join(dataRoot, "cookies.txt"), `${value}\n`);
    }
    return super.isLoggedOut(page);
  }

  @replaySafe
  override async getInvoices() {
    if (scenario === "noisy") {
      console.log("noise from console.log");
      process.stdout.write("noise from stdout\n");
    }
    return super.getInvoices();
  }

  override async updateInvoice(invoice: { id: string; amount: number }): Promise<void> {
    if (scenario === "slow-update") {
      process.stderr.write("updating\n");
      await this.page.waitForTimeout(1500);
    }
    return super.updateInvoice(invoice);
  }
}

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
    call: (api, invoice) => api.updateInvoice(invoice),
  },
  fail: {
    description: "Fail.",
    effect: "reads",
    input: z.object({}),
    call: async () => {
      throw new Error("the scraper broke");
    },
  },
});

const platform = { secrets: new MemorySecrets(), dataRoot };
await new AccountStore(platform, "demo", "default").setCredentials({
  username: "demo",
  password: scenario === "wrong-password" ? "wrong-horse" : "correct-horse",
});
const invoices = await createApiWith(
  Scenario,
  {
    site: "demo",
    baseURL,
    startPath: "/invoices",
    minPageIntervalMs: 0,
    prompts: mcpPrompts(),
    ...(marker && { launch: { args: [marker] } }),
  },
  platform,
);
await serveMcp(invoices, tools, { name: "demo-invoices", allowChanges: true });
