import { test, vi } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { Pacer } from "../src/pacing/pacer.js";
import { demoSetup } from "./helpers.js";

test("diag: release and arrival times", async () => {
  const releases: number[] = [];
  const real = Pacer.prototype.loaded;
  vi.spyOn(Pacer.prototype, "loaded").mockImplementation(function (this: Pacer) {
    releases.push(Date.now());
    real.call(this);
  });
  for (let run = 0; run < 8; run++) {
    releases.length = 0;
    const { api, stats } = await demoSetup();
    const made = await api(InvoiceApiImpl, { minPageIntervalMs: 1000 });
    if (run % 2) {
      await made.getInvoices();
    } else {
      await made.authenticate();
      await Promise.all(Array.from({ length: 5 }, () => made.getInvoices()));
    }
    const at = (await stats()).pageLoads.map((l) => l.at);
    const d = (t: number[]) => t.slice(1).map((v, i) => v - t[i]!).join(" ");
    process.stdout.write(`DIAG ${run} release gaps ${d(releases)} | arrival gaps ${d(at)} | first lag ${at[0]! - releases[0]!}\n`);
  }
}, 240_000);
