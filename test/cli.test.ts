import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { runCli } from "../src/cli/main.js";
import type { Terminal } from "../src/cli/prompt.js";
import { AccountStore } from "../src/store/account.js";
import { testPlatform } from "./helpers.js";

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
    expect(script.asked).toEqual(["Username", "hidden Password"]);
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
