import { randomBytes } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { AccountStore } from "../src/store/account.js";
import { ResultCache } from "../src/store/result-cache.js";
import { open } from "../src/store/sealed-file.js";
import { testPlatform } from "./helpers.js";

const baseURL = "http://site.example";

async function setup(options: { cacheDir?: string } = {}) {
  const platform = await testPlatform();
  const account = new AccountStore(platform, "acme", "me");
  const key = await account.getOrCreateKey();
  const cache = new ResultCache(account, { baseURL, ...options });
  const put = (name: string, args: unknown[], value: unknown, version?: number) =>
    cache.write(name, args, version === undefined ? {} : { version }, value, key, cache.revision);
  const get = (name: string, args: unknown[], version?: number) =>
    cache.read(name, args, version === undefined ? {} : { version });
  return { platform, account, key, cache, put, get };
}

async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

describe("result cache", () => {
  test("returns a stored value with dates and nested arrays", async () => {
    const { put, get } = await setup();
    const value = { when: new Date("2020-02-03T04:05:06Z"), rows: [[1, 2], [3]] };
    await put("list", ["a"], value);
    expect(await get("list", ["a"])).toEqual({ value });
    expect(await get("list", ["b"])).toBeNull();
    expect(await get("other", ["a"])).toBeNull();
  });

  test("ignores property order and undefined properties", async () => {
    const { put, get } = await setup();
    await put("list", [{ a: 1, b: 2 }], "found");
    expect(await get("list", [{ b: 2, a: 1, c: undefined }])).toEqual({ value: "found" });
  });

  test.each([
    ["undefined and null in an array", [[undefined]], [[null]]],
    ["a number and its text", [1], ["1"]],
    ["null and its text", [null], ["null"]],
    ["one and two arguments", ["a,b"], ["a", "b"]],
  ])("keeps %s apart", async (_name, one, other) => {
    const { put, get } = await setup();
    await put("list", one, "one");
    expect(await get("list", other)).toBeNull();
  });

  test("keeps versions, base URLs and accounts apart", async () => {
    const { platform, account, key, put, get } = await setup();
    await put("list", [], "first");
    expect(await get("list", [], 1)).toEqual({ value: "first" });
    expect(await get("list", [], 2)).toBeNull();
    expect(await new ResultCache(account, { baseURL: "http://other.example" }).read("list", [], {})).toBeNull();
    const other = new AccountStore(platform, "acme", "other");
    await platform.secrets.set("key:acme:other", key.toString("base64"));
    expect(await new ResultCache(other, { baseURL }).read("list", [], {})).toBeNull();
  });

  const loop: unknown[] = [];
  loop.push(loop);
  test.each<[string, unknown]>([
    ["a function", () => 1],
    ["a date", new Date()],
    ["NaN", NaN],
    ["infinity", Infinity],
    ["a class instance", new (class Query {})()],
    ["a map", new Map()],
    ["a bigint", 1n],
    ["a symbol key", { [Symbol("s")]: 1 }],
    ["a cycle", loop],
  ])("refuses %s as an argument", async (_name, argument) => {
    const { get } = await setup();
    await expect(get("list", [{ deep: argument }])).rejects.toThrow("plain data");
  });

  test("an old entry is a miss and is removed; without maxAgeMs it is kept", async () => {
    const { platform, key, cache } = await setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(new Date("2016-01-01T00:00:00Z"));
    await cache.write("short", [], { maxAgeMs: 1000 }, "s", key, cache.revision);
    await cache.write("long", [], {}, "l", key, cache.revision);
    expect(await cache.read("short", [], { maxAgeMs: 1000 })).toEqual({ value: "s" });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    expect(await cache.read("long", [], {})).toEqual({ value: "l" });
    expect(await cache.read("short", [], { maxAgeMs: 1000 })).toBeNull();
    expect(await files(platform.dataRoot)).toHaveLength(1);
  });

  test("an altered file, a renamed file and a replaced key are misses", async () => {
    const { platform, put, get } = await setup();
    await put("list", ["a"], "a");
    const [first] = await files(platform.dataRoot);
    await put("list", ["b"], "b");
    const second = (await files(platform.dataRoot)).find((file) => file !== first)!;

    const content = await readFile(first!);
    content[content.length - 1] = content[content.length - 1]! ^ 1;
    await writeFile(first!, content);
    expect(await get("list", ["a"])).toBeNull();

    await rm(first!);
    await rename(second, first!);
    expect(await get("list", ["a"])).toBeNull();

    await put("list", ["c"], "c");
    await platform.secrets.set("key:acme:me", randomBytes(32).toString("base64"));
    expect(await get("list", ["c"])).toBeNull();
    await platform.secrets.delete("key:acme:me");
    expect(await get("list", ["c"])).toBeNull();
  });

  test("no file or file name shows the method, the argument or the value", async () => {
    const { platform, put } = await setup();
    await put("findSecretThings", ["needle-argument"], "needle-value");
    const [file] = await files(platform.dataRoot);
    const content = await readFile(file!);
    for (const word of ["findSecretThings", "needle-argument", "needle-value"]) {
      expect(path.relative(platform.dataRoot, file!)).not.toContain(word);
      expect(content.includes(word)).toBe(false);
    }
  });

  test("remove() deletes one entry, one method or everything, and nothing next to it", async () => {
    const platform = await testPlatform();
    const cacheDir = path.join(platform.dataRoot, "shared");
    const account = new AccountStore(platform, "acme", "me");
    const key = await account.getOrCreateKey();
    const cache = new ResultCache(account, { baseURL, cacheDir });
    const fill = async () => {
      for (const [name, argument] of [["a", 1], ["a", 2], ["b", 1]] as const) {
        await cache.write(name, [argument], {}, "x", key, cache.revision);
      }
    };
    const present = async () =>
      Promise.all(
        ([["a", 1], ["a", 2], ["b", 1]] as const).map(async ([name, arg]) => !!(await cache.read(name, [arg], {}))),
      );
    await fill();
    const neighbor = path.join(cacheDir, "neighbor.txt");
    await writeFile(neighbor, "keep");

    await cache.remove("a", [1], {});
    expect(await present()).toEqual([false, true, true]);
    await fill();
    await cache.remove("a");
    expect(await present()).toEqual([false, false, true]);
    await fill();
    await cache.remove();
    expect(await present()).toEqual([false, false, false]);
    expect((await readFile(neighbor)).toString()).toBe("keep");
  });

  test("a value read before an invalidation is not stored after it", async () => {
    const { key, cache, get } = await setup();
    const before = cache.revision;
    await cache.remove("list");
    await cache.write("list", [], {}, "old", key, before);
    expect(await get("list", [])).toBeNull();
  });

  test("an invalidation during a write removes what was being written", async () => {
    const { key, cache, get } = await setup();
    const writing = cache.write("list", [], {}, "old", key, cache.revision);
    await Promise.all([writing, cache.remove("list")]);
    expect(await get("list", [])).toBeNull();
  });

  test("a session sealed before caching still opens", () => {
    const sealed = Buffer.from("TFBZRwGfGyNgwYKusOQtfIVOSC8JoCxb1aRyvRZrOYnJ1tChE74HXzrPZ14Nlh5S754c8zI=", "base64");
    const binding = { site: "acme", account: "me", kind: "session" } as const;
    expect(open(Buffer.alloc(32, 7), binding, sealed)?.toString()).toBe("saved before caching");
  });
});
