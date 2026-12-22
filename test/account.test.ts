import { createHash, randomBytes } from "node:crypto";
import { copyFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { CredentialsMissingError, LempuyangError } from "../src/errors.js";
import type { StorageState } from "../src/site-state.js";
import { AccountStore, listAccounts } from "../src/store/account.js";
import { testPlatform } from "./helpers.js";

const state: StorageState = { cookies: [], origins: [{ origin: "https://acme.example", localStorage: [] }] };
const credentials = { username: "me@acme.example", password: "p4ss:word" };

describe("account store", () => {
  test("names the folder after a hash of site and account", async () => {
    const platform = await testPlatform();
    const hash = createHash("sha256").update(JSON.stringify(["acme", "me"])).digest("hex").slice(0, 32);
    expect(new AccountStore(platform, "acme", "me").folder).toBe(path.join(platform.dataRoot, hash));
  });

  test("names with colons don't clash and are decoded when listed", async () => {
    const platform = await testPlatform();
    await new AccountStore(platform, "a:b", "c").setCredentials(credentials);
    await new AccountStore(platform, "a", "b:c").setCredentials(credentials);
    await new AccountStore(platform, "a", "b:c").getOrCreateKey();
    expect((await platform.secrets.list()).filter((n) => n.startsWith("credentials:")).sort()).toEqual([
      "credentials:a%3Ab:c",
      "credentials:a:b%3Ac",
    ]);
    expect(await listAccounts(platform.secrets)).toEqual([
      { site: "a", account: "b:c" },
      { site: "a:b", account: "c" },
    ]);
  });

  test("names ignore case, as Credential Manager does", async () => {
    const platform = await testPlatform();
    await new AccountStore(platform, "Acme", "Me").setCredentials(credentials);
    const lower = new AccountStore(platform, "acme", "me");
    expect(lower.folder).toBe(new AccountStore(platform, "Acme", "Me").folder);
    expect((await lower.getCredentials()).username).toBe(credentials.username);
  });

  test("stores credentials and names the command when they are missing", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    const missing = store.getCredentials();
    await expect(missing).rejects.toThrow(CredentialsMissingError);
    await expect(missing).rejects.toThrow("lempuyang credentials set acme --account me");
    await store.setCredentials(credentials);
    expect((await store.getCredentials()).password === credentials.password).toBe(true);
  });

  test("unreadable stored credentials are not quoted in the error", async () => {
    const platform = await testPlatform();
    await platform.secrets.set("credentials:acme:me", "not json hunter2");
    const error = await new AccountStore(platform, "acme", "me").getCredentials().catch((e: Error) => e);
    expect(error).toBeInstanceOf(LempuyangError);
    expect((error as Error).message.includes("hunter2")).toBe(false);
  });

  test("keeps a TOTP seed, and loads credentials stored without one", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    const totp = { secret: "JBSWY3DPEHPK3PXP", digits: 6, period: 30, algorithm: "SHA1" as const };
    await store.setCredentials({ ...credentials, totp });
    expect((await store.getCredentials()).totp).toEqual(totp);
    await platform.secrets.set("credentials:acme:me", JSON.stringify(credentials));
    expect((await store.getCredentials()).username).toBe(credentials.username);
  });

  test.each([[null], ["JBSWY3DPEHPK3PXP"], [{ secret: "JBSWY3DPEHPK3PXP" }]])(
    "a damaged seed (%j) makes the credentials unreadable",
    async (totp) => {
      const platform = await testPlatform();
      await platform.secrets.set("credentials:acme:me", JSON.stringify({ ...credentials, totp }));
      const error = await new AccountStore(platform, "acme", "me").getCredentials().catch((e: Error) => e);
      expect((error as Error).message).toContain("can't be read");
      expect((error as Error).message.includes("JBSWY3DP")).toBe(false);
    },
  );

  test("creates a 32-byte key once and replaces a broken one", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    const key = await store.getOrCreateKey();
    expect(key.length).toBe(32);
    expect((await store.getOrCreateKey()).equals(key)).toBe(true);
    await platform.secrets.set("key:acme:me", "c2hvcnQ=");
    expect((await store.getOrCreateKey()).length).toBe(32);
  });

  test("saves and loads a session without leaving temporary files", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    expect(await store.loadSession()).toBeNull();
    await store.saveSession(await store.getOrCreateKey(), state);
    expect(await store.loadSession()).toEqual(state);
    expect(await readdir(store.folder)).toEqual(["session.bin"]);
    await store.deleteSession();
    expect(await store.loadSession()).toBeNull();
  });

  test("gives null for a missing key and never creates one", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    await store.saveSession(randomBytes(32), state);
    expect(await store.loadSession()).toBeNull();
    expect(await platform.secrets.get("key:acme:me")).toBeNull();
  });

  test("gives null for a file copied from another account", async () => {
    const platform = await testPlatform();
    const mine = new AccountStore(platform, "acme", "me");
    const other = new AccountStore(platform, "acme", "other");
    const key = await mine.getOrCreateKey();
    await platform.secrets.set("key:acme:other", key.toString("base64"));
    await mine.saveSession(key, state);
    await other.saveSession(key, state);
    await copyFile(path.join(mine.folder, "session.bin"), path.join(other.folder, "session.bin"));
    expect(await other.loadSession()).toBeNull();
  });

  test("deleteAll removes credentials, key and files", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    await store.setCredentials(credentials);
    await store.saveSession(await store.getOrCreateKey(), state);
    expect(await store.deleteAll()).toBe(true);
    expect(await platform.secrets.list()).toEqual([]);
    expect(await readdir(platform.dataRoot)).toEqual([]);
    expect(await store.deleteAll()).toBe(false);
  });

  test("an unavailable keyring rejects and writes nothing", async () => {
    const platform = await testPlatform();
    const store = new AccountStore(platform, "acme", "me");
    platform.secrets.unavailable = true;
    for (const attempt of [
      () => store.getCredentials(),
      () => store.setCredentials(credentials),
      () => store.getOrCreateKey(),
      () => store.loadSession(),
      () => store.deleteAll(),
      () => listAccounts(platform.secrets),
    ]) {
      await expect(attempt()).rejects.toThrow("keyring unavailable");
    }
    expect(await readdir(platform.dataRoot)).toEqual([]);
  });
});
