import { mkdir, readFile, readdir, rm, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { createApiWith } from "../src/create-api.js";
import { SecretsLockedError } from "../src/errors.js";
import { AccountStore } from "../src/store/account.js";
import { Vault, type RuntimeFolder } from "../src/store/vault.js";
import { demoCredentials, demoSetup, testPlatform } from "./helpers.js";

const PASSPHRASE = "a long test passphrase";

async function folders(check: () => Promise<void> = async () => {}) {
  const { dataRoot } = await testPlatform();
  const runtime: RuntimeFolder = { path: path.join(dataRoot, "..", `${path.basename(dataRoot)}-run`), check };
  onTestFinished(() => rm(runtime.path, { recursive: true, force: true }));
  return { dataRoot, runtime, vault: new Vault(dataRoot, runtime) };
}

async function created() {
  const made = await folders();
  await made.vault.create(PASSPHRASE);
  return made;
}

const entries = async (dataRoot: string) =>
  (await readdir(path.join(dataRoot, "vault"))).filter((name) => name !== "header.bin");

/** Every file below `folder`, as one buffer. */
async function contents(folder: string): Promise<Buffer> {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = found.filter((entry) => entry.isFile());
  const read = await Promise.all(files.map((entry) => readFile(path.join(entry.parentPath, entry.name))));
  return Buffer.concat([Buffer.from(files.map((entry) => entry.name).join()), ...read]);
}

const operations = (vault: Vault) => [
  () => vault.get("key:demo:default"),
  () => vault.set("key:demo:default", "x"),
  () => vault.delete("key:demo:default"),
  () => vault.list(),
];

describe("the vault", () => {
  test("create, set, get, list and delete", async () => {
    const { vault } = await folders();
    expect(await vault.exists()).toBe(false);
    await vault.create(PASSPHRASE);
    expect(await vault.exists()).toBe(true);
    expect(await vault.get("credentials:demo:default")).toBeNull();
    await vault.set("credentials:demo:default", "first-secret");
    await vault.set("key:demo:default", "second-secret");
    expect((await vault.get("credentials:demo:default")) === "first-secret").toBe(true);
    expect((await vault.list()).sort()).toEqual(["credentials:demo:default", "key:demo:default"]);
    expect(await vault.delete("credentials:demo:default")).toBe(true);
    expect(await vault.delete("credentials:demo:default")).toBe(false);
    expect(await vault.list()).toEqual(["key:demo:default"]);
  });

  test("another program reads the same entries", async () => {
    const { vault, dataRoot, runtime } = await created();
    await vault.set("key:demo:default", "secret");
    expect((await new Vault(dataRoot, runtime).get("key:demo:default")) === "secret").toBe(true);
  });

  test.each([
    ["lock()", (made: Awaited<ReturnType<typeof created>>) => made.vault.lock()],
    ["a reboot", (made: Awaited<ReturnType<typeof created>>) => rm(made.runtime.path, { recursive: true })],
  ])("after %s every operation says it is locked", async (_name, end) => {
    const made = await created();
    await end(made);
    for (const operation of operations(made.vault)) await expect(operation()).rejects.toThrow(SecretsLockedError);
  });

  test("only the right passphrase unlocks it, with every entry", async () => {
    const { vault } = await created();
    await vault.set("key:demo:default", "secret");
    await vault.lock();
    expect(await vault.unlock("not the passphrase")).toBe(false);
    await expect(vault.list()).rejects.toThrow(SecretsLockedError);
    expect(await vault.unlock(PASSPHRASE)).toBe(true);
    expect((await vault.get("key:demo:default")) === "secret").toBe(true);
  });

  test("a passphrase unlocks however the keyboard composes its letters", async () => {
    const { vault } = await folders();
    await vault.create("caf\u0065\u0301 passphrase");
    await vault.lock();
    expect(await vault.unlock("caf\u00e9 passphrase")).toBe(true);
  });

  test("create on an existing vault throws and changes no file", async () => {
    const { vault, dataRoot } = await created();
    await vault.set("key:demo:default", "secret");
    const before = await contents(dataRoot);
    await expect(vault.create("another passphrase")).rejects.toThrow(/already/);
    expect((await contents(dataRoot)).equals(before)).toBe(true);
  });

  test("a folder that may not hold the key stops create before anything is written", async () => {
    const { vault, dataRoot } = await folders(async () => {
      throw new Error("not in memory");
    });
    await expect(vault.create(PASSPHRASE)).rejects.toThrow("not in memory");
    expect(await readdir(dataRoot)).toEqual([]);
  });

  test("a key from an older vault counts as locked", async () => {
    const { vault, dataRoot, runtime } = await created();
    const old = await readFile(path.join(runtime.path, "vault.key"));
    await rm(path.join(dataRoot, "vault"), { recursive: true });
    await vault.create(PASSPHRASE);
    await writeFile(path.join(runtime.path, "vault.key"), old);
    await expect(vault.get("key:demo:default")).rejects.toThrow(SecretsLockedError);
  });

  test.each([
    ["altered", (data: Buffer) => Buffer.from(data.map((byte, i) => (i === data.length - 1 ? byte ^ 1 : byte)))],
    ["truncated", (data: Buffer) => data.subarray(0, 20)],
  ])("an %s entry is an error, never a missing one", async (_name, change) => {
    const { vault, dataRoot } = await created();
    await vault.set("key:demo:default", "secret");
    const file = path.join(dataRoot, "vault", (await entries(dataRoot))[0]!);
    await writeFile(file, change(await readFile(file)));
    const error = await vault.get("key:demo:default").then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SecretsLockedError);
  });

  test("an entry renamed to another's file doesn't open", async () => {
    const { vault, dataRoot } = await created();
    await vault.set("key:demo:default", "one");
    const [first] = await entries(dataRoot);
    await vault.set("key:demo:other", "two");
    const second = (await entries(dataRoot)).find((name) => name !== first)!;
    await rename(path.join(dataRoot, "vault", second), path.join(dataRoot, "vault", first!));
    await expect(vault.get("key:demo:default")).rejects.toThrow(/can't be read/);
  });

  test("a damaged header is an error, not a wrong passphrase", async () => {
    const { vault, dataRoot } = await created();
    await writeFile(path.join(dataRoot, "vault", "header.bin"), "LPYV");
    await expect(vault.unlock(PASSPHRASE)).rejects.toThrow(/can't be read/);
    await expect(vault.get("key:demo:default")).rejects.toThrow(/can't be read/);
  });

  test("two programs writing different secrets keep both", async () => {
    const { vault, dataRoot, runtime } = await created();
    await Promise.all([vault.set("key:demo:a", "one"), new Vault(dataRoot, runtime).set("key:demo:b", "two")]);
    expect((await vault.list()).sort()).toEqual(["key:demo:a", "key:demo:b"]);
  });

  test("no file in the data folder holds a name, a value, the passphrase or the key", async () => {
    const { vault, dataRoot, runtime } = await created();
    await vault.set("credentials:site-name:account-name", "secret-value");
    const stored = await contents(dataRoot);
    const key = await readFile(path.join(runtime.path, "vault.key"));
    for (const hidden of ["site-name", "account-name", "secret-value", PASSPHRASE, key, key.toString("base64")]) {
      expect(stored.includes(hidden)).toBe(false);
    }
  });

  test("an API says it is locked, and works after unlock without a restart", async () => {
    const { site, stats } = await demoSetup();
    const { vault, dataRoot } = await created();
    const platform = { secrets: vault, dataRoot };
    await new AccountStore(platform, "demo", "default").setCredentials(demoCredentials);
    await vault.lock();
    const invoices = await createApiWith(
      InvoiceApiImpl,
      { site: "demo", baseURL: site.url, startPath: "/invoices", minPageIntervalMs: 0 },
      platform,
    );
      onTestFinished(() => invoices.close());
    await expect(invoices.getInvoices()).rejects.toThrow(SecretsLockedError);
    expect((await stats()).pageLoads).toEqual([]);
    await vault.unlock(PASSPHRASE);
    expect(await invoices.getInvoices()).toHaveLength(3);
  });

  test("a running API that must log in again says the vault is locked", async () => {
    const { site, control } = await demoSetup();
    const { vault, dataRoot } = await created();
    const platform = { secrets: vault, dataRoot };
    await new AccountStore(platform, "demo", "default").setCredentials(demoCredentials);
    const invoices = await createApiWith(
      InvoiceApiImpl,
      { site: "demo", baseURL: site.url, startPath: "/invoices", minPageIntervalMs: 0 },
      platform,
    );
    onTestFinished(() => invoices.close());
    await invoices.getInvoices();
    await vault.lock();
    await control("expire-sessions");
    await expect(invoices.getInvoices()).rejects.toThrow(SecretsLockedError);
    await vault.unlock(PASSPHRASE);
    expect(await invoices.getInvoices()).toHaveLength(3);
  });
});
