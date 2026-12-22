import { z } from "zod";
import { createApiWith } from "../../src/create-api.js";
import { describeTools, mcpPrompts, serveMcp } from "../../src/mcp/index.js";
import { defaultPlatform, type Platform } from "../../src/platform/index.js";
import { InvoiceApiImpl, type InvoiceApi } from "./invoice-api.js";

const invoiceTools = describeTools<InvoiceApi>()({
  list_invoices: {
    description: "List all invoices with their number, customer and amount.",
    effect: "reads",
    input: z.object({}),
    call: (api) => api.getInvoices(),
  },
  get_invoice: {
    description: "Get one invoice in full, including its lines.",
    effect: "reads",
    input: z.object({ id: z.string().describe("Invoice number, such as INV-002") }),
    call: (api, { id }) => api.getInvoice(id),
  },
  update_invoice: {
    description: "Change the amount of an invoice.",
    effect: "changes",
    input: z.object({ id: z.string(), amount: z.number() }),
    call: (api, invoice) => api.updateInvoice(invoice),
  },
});

export async function runDemoMcp({ baseURL, platform }: { baseURL: string; platform: Platform }): Promise<void> {
  const invoices = await createApiWith(
    InvoiceApiImpl,
    { site: "demo", baseURL, startPath: "/invoices", minPageIntervalMs: 0, prompts: mcpPrompts() },
    platform,
  );
  await serveMcp(invoices, invoiceTools, { name: "demo-invoices" });
}

if (import.meta.main) {
  await runDemoMcp({ baseURL: "http://127.0.0.1:4717", platform: defaultPlatform() });
}
