import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { DEMO_SEED } from "../examples/demo-site/server.js";
import { AccountStore } from "../src/store/account.js";
import { demoCredentials, demoSetup } from "./helpers.js";

async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

/** A session saved on disk, and a way to make the next call against it. */
async function saved() {
  const setup = await demoSetup();
  const first = await setup.api(InvoiceApiImpl);
  await first.getInvoices();
  await first.updateInvoice({ id: "INV-001", customer: "", amount: 5 });
  await first.close();
  const next = async (account = "default") => {
    const invoices = await setup.api(InvoiceApiImpl, { account });
    expect(await invoices.getInvoices()).toHaveLength(3);
    await invoices.close();
    return (await setup.stats()).logins;
  };
  return { ...setup, next, sessionFile: path.join(setup.account.folder, "session.bin") };
}

describe("data protection", () => {
  test("no file holds the username, password or cookie value", async () => {
    const { platform, account } = await saved();
    const cookie = (await account.loadSession())!.cookies.find((c) => c.name === "session")!.value;
    const found = await files(platform.dataRoot);
    expect(found.map((f) => path.basename(f))).toEqual(["session.bin"]);
    const content = await readFile(found[0]!);
    for (const secret of [demoCredentials.username, demoCredentials.password, cookie]) {
      const plain = Buffer.from(secret);
      for (const form of [plain, Buffer.from(secret, "utf16le"), Buffer.from(plain.toString("base64"))]) {
        expect(content.includes(form)).toBe(false);
      }
    }
  });

  test("no file holds the seed", async () => {
    const { platform, api } = await demoSetup({ mode: "totp", storeSeed: true });
    await (await api(InvoiceApiImpl)).getInvoices();
    const found = await files(platform.dataRoot);
    expect(found.length).toBeGreaterThan(0);
    for (const file of found) {
      const content = await readFile(file);
      for (const form of [Buffer.from(DEMO_SEED), Buffer.from(DEMO_SEED, "utf16le")]) {
        expect(content.includes(form)).toBe(false);
      }
    }
  });

  test("an altered file causes one fresh login", async () => {
    const { sessionFile, next } = await saved();
    const content = await readFile(sessionFile);
    content[content.length - 1] = content[content.length - 1]! ^ 1;
    await writeFile(sessionFile, content);
    expect(await next()).toBe(2);
  });

  test("a missing key causes one fresh login", async () => {
    const { platform, next } = await saved();
    await platform.secrets.delete("key:demo:default");
    expect(await next()).toBe(2);
  });

  test("a file copied from another account causes one fresh login", async () => {
    const { platform, sessionFile, next } = await saved();
    const other = new AccountStore(platform, "demo", "other");
    await other.setCredentials(demoCredentials);
    await platform.secrets.set("key:demo:other", (await platform.secrets.get("key:demo:default"))!);
    await other.saveSession(await other.getOrCreateKey(), { cookies: [], origins: [] });
    await copyFile(sessionFile, path.join(other.folder, "session.bin"));
    expect(await next("other")).toBe(2);
  });

  test("an unavailable keyring rejects the call and writes nothing", async () => {
    const { api, platform, stats } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    platform.secrets.unavailable = true;
    await expect(invoices.getInvoices()).rejects.toThrow("keyring unavailable");
    expect((await stats()).pageLoads).toEqual([]);
    expect(await readdir(platform.dataRoot)).toEqual([]);
  });
});
