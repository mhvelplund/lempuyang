import { createApiWith } from "../../src/create-api.js";
import { CredentialsMissingError, SessionExpiredError } from "../../src/errors.js";
import { defaultPlatform, type Platform } from "../../src/platform/index.js";
import { InvoiceApiImpl } from "./invoice-api.js";
import type { DemoStats } from "./server.js";

export interface DemoOptions {
  baseURL: string;
  platform: Platform;
  print(line: string): void;
}

export class SiteNotRunning extends Error {}

/** Says in one line why a demo stopped. */
export function reportFailure(error: unknown, print: (line: string) => void): void {
  if (error instanceof SiteNotRunning) {
    print("The demo site isn't running. Start it in another terminal with: mise run demo-site");
  } else if (error instanceof CredentialsMissingError) {
    print("No demo credentials. Run: node dist/cli/main.js credentials set demo (demo / correct-horse)");
  } else {
    print(error instanceof Error ? error.message : String(error));
  }
}

export async function runDemo({ baseURL, platform, print }: DemoOptions): Promise<void> {
  const control = async (what: string, method = "POST") => {
    const response = await fetch(`${baseURL}/__test/${what}`, { method }).catch(() => {
      throw new SiteNotRunning();
    });
    return response;
  };
  const stats = async () => (await (await control("stats", "GET")).json()) as DemoStats;
  const step = (text: string, detail: string) => print(`${text.padEnd(42)}(${detail})`);
  const open = () =>
    createApiWith(InvoiceApiImpl, { site: "demo", baseURL, startPath: "/invoices", minPageIntervalMs: 0 }, platform);

  // Ends old sessions too, so that every run starts the same.
  await control("reset");

  {
    await using first = await open();
    const invoices = await first.getInvoices();
    step(`1. Listed ${invoices.length} invoices`, `logins so far: ${(await stats()).logins}`);
  }

  await using api = await open();
  let invoices = await api.getInvoices();
  step(`2. Listed ${invoices.length} invoices from a new browser`, `logins so far: ${(await stats()).logins}`);

  await control("expire-sessions");
  print("3. Expired the session on the server");

  invoices = await api.getInvoices();
  step(`4. Listed ${invoices.length} invoices`, `logins so far: ${(await stats()).logins}`);

  const invoice = invoices.find((i) => i.id === "INV-002")!;
  await control("expire-sessions");
  await api.updateInvoice({ ...invoice, amount: invoice.amount + 1 });
  const after = await stats();
  step("5. Expired the session, updated INV-002", `logins so far: ${after.logins}, updates: ${after.updates}`);

  await control("expire-during-next-update");
  try {
    await api.updateInvoice({ ...invoice, amount: invoice.amount + 2 });
    throw new Error("The interrupted update should have failed.");
  } catch (error) {
    if (!(error instanceof SessionExpiredError)) throw error;
    const { updates } = await stats();
    print(`6. Session ended during an update: ${error.name} (updates: ${updates}, not ${updates + 1})`);
  }
}

export async function demoCommand(options: DemoOptions): Promise<number> {
  try {
    await runDemo(options);
    return 0;
  } catch (error) {
    reportFailure(error, options.print);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await demoCommand({
    baseURL: "http://127.0.0.1:4717",
    platform: defaultPlatform(),
    print: (line) => console.log(line),
  });
}
