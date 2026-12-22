import { createApiWith } from "../../src/create-api.js";
import { defaultPlatform } from "../../src/platform/index.js";
import { HumanActionRequiredError, terminalPrompts, type HumanPrompts } from "../../src/index.js";
import { reportFailure, SiteNotRunning, type DemoOptions } from "./demo.js";
import { InvoiceApiImpl } from "./invoice-api.js";

export interface DemoLoginOptions extends DemoOptions {
  prompts: HumanPrompts;
  headed: boolean;
}

export async function runDemoLogin({ baseURL, platform, print, prompts, headed }: DemoLoginOptions): Promise<number> {
  try {
    await fetch(`${baseURL}/__test/stats`).catch(() => {
      throw new SiteNotRunning();
    });
    let approval = false;
    const watched: HumanPrompts = {
      ...prompts,
      showApproval: (request) => {
        approval = true;
        return prompts.showApproval(request);
      },
    };
    const options = { site: "demo", baseURL, startPath: "/invoices", minPageIntervalMs: 0, prompts: watched };
    await using api = await createApiWith(InvoiceApiImpl, options, platform);
    if (headed) await api.authenticate({ headed: true });
    const invoices = await api.getInvoices();
    print(`${approval ? "Approved. " : ""}Listed ${invoices.length} invoices.`);
    return 0;
  } catch (error) {
    if (error instanceof HumanActionRequiredError) {
      const hint = error.need === "challenge" ? " Here: mise run demo-login -- --headed" : "";
      print(`${error.name}: ${error.message}${hint}`);
    } else {
      reportFailure(error, print);
    }
    return 1;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const headed = args[0] === "--headed";
  if (args.length > (headed ? 1 : 0)) {
    console.error("Usage: mise run demo-login [-- --headed]");
    process.exit(2);
  }
  process.exitCode = await runDemoLogin({
    baseURL: "http://127.0.0.1:4717",
    platform: defaultPlatform(),
    print: (line) => console.log(line),
    prompts: terminalPrompts(),
    headed,
  });
}
