import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/cli/main.js";
import type { Terminal } from "../src/cli/prompt.js";
import { AccountStore } from "../src/store/account.js";
import { Vault } from "../src/store/vault.js";
import { testPlatform } from "./helpers.js";

const OPTIONAL = "TOTP seed (optional, press Enter to skip)";
const STORED = "TOTP seed (Enter keeps the stored one, - removes it)";
const SEED = "JBSWY3DPEHPK3PXP";

function scripted(...answers: string[]) {
  const asked: string[] = [];
  const output: string[] = [];
  const next = (label: string) => {
    asked.push(label);
    return Promise.resolve(answers.shift() ?? "");
  };
  const terminal: Terminal = {
    ask: (label) => next(label),
    askHidden: (label) => next(`hidden ${label}`),
    print: (line) => output.push(line),
    printError: (line) => output.push(line),
  };
  return { terminal, asked, output, text: () => output.join("\n") };
}

async function withSession() {
  const platform = await testPlatform();
  await runCli(["credentials", "set", "demo"], platform, scripted("first-user", "pw-one").terminal);
  const store = new AccountStore(platform, "demo", "default");
  await store.saveSession(await store.getOrCreateKey(), { cookies: [], origins: [] });
  return { platform, store, sessionFile: path.join(store.folder, "session.bin") };
}

describe("credentials commands", () => {
  test("set asks for the username, then the hidden password", async () => {
    const platform = await testPlatform();
    const script = scripted("demo", "correct-horse");
    expect(await runCli(["credentials", "set", "demo"], platform, script.terminal)).toBe(0);
    expect(script.asked).toEqual(["Username", "hidden Password", `hidden ${OPTIONAL}`]);
    expect(script.text().includes("correct-horse")).toBe(false);
    const stored = await new AccountStore(platform, "demo", "default").getCredentials();
    expect(stored.password === "correct-horse").toBe(true);
  });

  test("set uses --account", async () => {
    const platform = await testPlatform();
    await runCli(["credentials", "set", "demo", "--account", "me"], platform, scripted("u", "p").terminal);
    expect(await platform.secrets.list()).toEqual(["credentials:demo:me"]);
  });

  test.each([
    [["credentials", "set", "demo", "--password", "x"]],
    [["credentials", "set", "demo", "x"]],
    [["credentials", "set"]],
    [["credentials", "list", "demo"]],
    [["credentials", "forget", "demo"]],
    [[]],
  ])("wrong usage %j returns 2 and stores nothing", async (args) => {
    const platform = await testPlatform();
    const script = scripted("u", "p");
    expect(await runCli(args, platform, script.terminal)).toBe(2);
    expect(script.asked).toEqual([]);
    expect(await platform.secrets.list()).toEqual([]);
  });

  test.each([
    ["", "p"],
    ["u", ""],
  ])("an empty value (%j, %j) returns 1", async (username, password) => {
    const platform = await testPlatform();
    expect(await runCli(["credentials", "set", "demo"], platform, scripted(username, password).terminal)).toBe(1);
    expect(await platform.secrets.list()).toEqual([]);
  });

  test("credentials over the keyring limit return 1 with a clear message", async () => {
    const platform = await testPlatform();
    const script = scripted("u", "p".repeat(1280));
    expect(await runCli(["credentials", "set", "demo"], platform, script.terminal)).toBe(1);
    expect(script.text()).toContain("too long");
    expect(script.text().includes("pppp")).toBe(false);
    expect(await platform.secrets.list()).toEqual([]);
  });

  test("list prints names only", async () => {
    const platform = await testPlatform();
    await runCli(["credentials", "set", "demo"], platform, scripted("user-x", "pw-y").terminal);
    const script = scripted();
    expect(await runCli(["credentials", "list"], platform, script.terminal)).toBe(0);
    expect(script.output).toEqual(["demo  default"]);
  });

  test("delete removes both entries and the folder", async () => {
    const { platform, store } = await withSession();
    expect(await runCli(["credentials", "delete", "demo"], platform, scripted().terminal)).toBe(0);
    expect(await platform.secrets.list()).toEqual([]);
    expect(existsSync(store.folder)).toBe(false);
    expect(await runCli(["credentials", "delete", "demo"], platform, scripted().terminal)).toBe(1);
  });

  test("a different username deletes the saved session", async () => {
    const { platform, sessionFile } = await withSession();
    await runCli(["credentials", "set", "demo"], platform, scripted("second-user", "pw-two").terminal);
    expect(existsSync(sessionFile)).toBe(false);
  });

  test("the same username keeps the saved session", async () => {
    const { platform, sessionFile } = await withSession();
    await runCli(["credentials", "set", "demo"], platform, scripted("first-user", "new-password").terminal);
    expect(existsSync(sessionFile)).toBe(true);
  });
});

describe("the TOTP seed", () => {
  const stored = (platform: Awaited<ReturnType<typeof testPlatform>>) =>
    new AccountStore(platform, "demo", "default").getCredentials();
  const set = (platform: Awaited<ReturnType<typeof testPlatform>>, ...answers: string[]) => {
    const script = scripted(...answers);
    return runCli(["credentials", "set", "demo"], platform, script.terminal).then((code) => ({ code, ...script }));
  };

  test.each([
    ["a bare seed", "jbsw y3dp ehpk 3pxp"],
    ["a link", `otpauth://totp/Demo:demo?secret=${SEED}&issuer=Demo`],
  ])("stores %s parsed", async (_name, answer) => {
    const platform = await testPlatform();
    const result = await set(platform, "u", "p", answer);
    expect(result.code).toBe(0);
    expect((await stored(platform)).totp).toEqual({ secret: SEED, digits: 6, period: 30, algorithm: "SHA1" });
    expect(result.text().includes(SEED)).toBe(false);
  });

  test("an empty answer stores no seed", async () => {
    const platform = await testPlatform();
    await set(platform, "u", "p", "");
    expect("totp" in (await stored(platform))).toBe(false);
  });

  test("a new password keeps the stored seed", async () => {
    const platform = await testPlatform();
    await set(platform, "u", "p", SEED);
    const result = await set(platform, "u", "new-password", "");
    expect(result.asked[2]).toBe(`hidden ${STORED}`);
    expect((await stored(platform)).totp?.secret === SEED).toBe(true);
    expect((await stored(platform)).password === "new-password").toBe(true);
  });

  test("- removes the stored seed", async () => {
    const platform = await testPlatform();
    await set(platform, "u", "p", SEED);
    expect((await set(platform, "u", "p", "-")).code).toBe(0);
    expect((await stored(platform)).totp).toBeUndefined();
  });

  test.each([
    ["another username", ["U", "p", ""]],
    ["-", ["u", "p", "-"]],
  ])("says that the seed was removed, after %s", async (_name, answers) => {
    const platform = await testPlatform();
    await set(platform, "u", "p", SEED);
    expect((await set(platform, ...answers)).text()).toContain("Removed the stored TOTP seed.");
    expect((await set(platform, "u", "p", "")).text()).not.toContain("Removed");
  });

  test("another username drops the old seed", async () => {
    const platform = await testPlatform();
    await set(platform, "u", "p", SEED);
    const result = await set(platform, "other", "p", "");
    expect(result.asked[2]).toBe(`hidden ${OPTIONAL}`);
    expect((await stored(platform)).totp).toBeUndefined();
  });

  test("an invalid seed changes nothing and isn't repeated", async () => {
    const { platform, sessionFile } = await withSession();
    const result = await set(platform, "second-user", "pw-two", "not-a-seed-0189");
    expect(result.code).toBe(1);
    expect(result.text().includes("0189")).toBe(false);
    expect(existsSync(sessionFile)).toBe(true);
    expect((await stored(platform)).username).toBe("first-user");
  });

  test("counts toward the keyring limit", async () => {
    const platform = await testPlatform();
    const password = "p".repeat(1150);
    expect((await set(platform, "u", password, "")).code).toBe(0);
    const result = await set(platform, "u", password, "A".repeat(128));
    expect(result.code).toBe(1);
    expect(result.text()).toContain("too long");
  });
});

describe("vault commands", () => {
  const PASSPHRASE = "a long test passphrase";
  const NOTICE = "Enable lingering.";

  async function server() {
    const { dataRoot } = await testPlatform();
    const vault = new Vault(dataRoot, { path: path.join(dataRoot, "run"), check: async () => {} });
    return { secrets: vault, dataRoot, vault, vaultNotice: async () => NOTICE };
  }

  const run = async (platform: Awaited<ReturnType<typeof server>>, args: string[], ...answers: string[]) => {
    const script = scripted(...answers);
    return { code: await runCli(args, platform, script.terminal), ...script };
  };

  test("create asks twice, unlocks and prints what to know", async () => {
    const platform = await server();
    const made = await run(platform, ["vault", "create"], PASSPHRASE, PASSPHRASE);
    expect(made.code).toBe(0);
    expect(made.asked).toEqual(["hidden Passphrase", "hidden Repeat the passphrase"]);
    expect(made.text()).toContain("can't be recovered");
    expect(made.text()).toContain("no longer used");
    expect(made.text()).toContain(NOTICE);
    expect(made.text().includes(PASSPHRASE)).toBe(false);
    expect((await run(platform, ["credentials", "set", "demo"], "u", "p")).code).toBe(0);
    expect((await run(platform, ["credentials", "list"])).output).toEqual(["demo  default"]);
    expect((await run(platform, ["credentials", "delete", "demo"])).code).toBe(0);
  });

  test("lock, then unlock", async () => {
    const platform = await server();
    await run(platform, ["vault", "create"], PASSPHRASE, PASSPHRASE);
    expect((await run(platform, ["vault", "lock"])).code).toBe(0);
    const wrong = await run(platform, ["vault", "unlock"], "not the passphrase");
    expect(wrong.code).toBe(1);
    expect(wrong.text()).toBe("Wrong passphrase.");
    const right = await run(platform, ["vault", "unlock"], PASSPHRASE);
    expect(right.code).toBe(0);
    expect(right.asked).toEqual(["hidden Passphrase"]);
    expect(right.text()).toContain(NOTICE);
    expect(right.text().includes(PASSPHRASE)).toBe(false);
    expect(await platform.vault.list()).toEqual([]);
  });

  test.each([
    ["differ", PASSPHRASE, `${PASSPHRASE}!`],
    ["are too short", "elevenchars", "elevenchars"],
  ])("passphrases that %s create nothing", async (_name, first, second) => {
    const platform = await server();
    const made = await run(platform, ["vault", "create"], first, second);
    expect(made.code).toBe(1);
    expect(made.text().includes(first)).toBe(false);
    expect(await platform.vault.exists()).toBe(false);
  });

  test("lock without a vault doesn't claim to have locked anything", async () => {
    const result = await run(await server(), ["vault", "lock"]);
    expect(result.code).toBe(1);
    expect(result.text()).toBe("There is no vault. Run: lempuyang vault create");
  });

  test("create twice, and unlock without a vault, return 1", async () => {
    const platform = await server();
    const early = await run(platform, ["vault", "unlock"], PASSPHRASE);
    expect(early.code).toBe(1);
    expect(early.asked).toEqual([]);
    expect(early.text()).toContain("lempuyang vault create");
    await run(platform, ["vault", "create"], PASSPHRASE, PASSPHRASE);
    const again = await run(platform, ["vault", "create"], PASSPHRASE, PASSPHRASE);
    expect(again.code).toBe(1);
    expect(again.asked).toEqual([]);
  });

  test.each([
    [["vault", "create", "extra"]],
    [["vault", "unlock", "--account", "me"]],
    [["vault", "destroy"]],
    [["vault"]],
  ])("wrong usage %j returns 2", async (args) => {
    const platform = await server();
    const result = await run(platform, args);
    expect(result.code).toBe(2);
    for (const command of ["create", "unlock", "lock"]) expect(result.text()).toContain(`lempuyang vault ${command}`);
    expect(await platform.vault.exists()).toBe(false);
  });

  test.each(["create", "unlock", "lock"])("%s on a computer with its own keyring returns 1", async (command) => {
    const script = scripted();
    expect(await runCli(["vault", command], await testPlatform(), script.terminal)).toBe(1);
    expect(script.text()).toBe("This computer's own keyring is used, so there is no vault.");
  });
});
