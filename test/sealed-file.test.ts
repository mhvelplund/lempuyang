import { randomBytes } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { open, seal, writeAtomic, type Binding } from "../src/store/sealed-file.js";
import { testPlatform } from "./helpers.js";

const key = randomBytes(32);
const binding: Binding = { site: "acme", account: "me", kind: "session" };
const plain = Buffer.from("session content");

describe("sealed file", () => {
  test("round trip, header and a new nonce each time", () => {
    const sealed = seal(key, binding, plain);
    expect(sealed.subarray(0, 4).toString("ascii")).toBe("LPYG");
    expect(sealed[4]).toBe(1);
    expect(sealed.includes(plain)).toBe(false);
    expect(open(key, binding, sealed)?.equals(plain)).toBe(true);
    expect(seal(key, binding, plain).equals(sealed)).toBe(false);
  });

  test.each([
    ["magic", 0],
    ["version", 4],
    ["nonce", 5],
    ["tag", 17],
    ["content", 33],
  ])("a changed %s byte gives null", (_name, index) => {
    const sealed = seal(key, binding, plain);
    sealed[index] = sealed[index]! ^ 1;
    expect(open(key, binding, sealed)).toBeNull();
  });

  test("another key or binding gives null", () => {
    const sealed = seal(key, binding, plain);
    expect(open(randomBytes(32), binding, sealed)).toBeNull();
    expect(open(key, { ...binding, site: "other" }, sealed)).toBeNull();
    expect(open(key, { ...binding, account: "other" }, sealed)).toBeNull();
    expect(open(key, { ...binding, kind: "trace" as "session" }, sealed)).toBeNull();
  });

  test("an empty or truncated file gives null", () => {
    const sealed = seal(key, binding, plain);
    for (const length of [0, 4, 20, 32, sealed.length - 1]) {
      expect(open(key, binding, sealed.subarray(0, length))).toBeNull();
    }
  });

  test("still opens a session sealed before the vault existed", () => {
    const sealed = Buffer.from("TFBZRwFEMJJLC21efpD0HkKfUvhmuT0RCa2q5dY5JwMZESfHe+btvRiQ48WgPapGUSiutTObMd0=", "base64");
    expect(open(Buffer.alloc(32, 7), binding, sealed)?.toString()).toBe("sealed before the vault");
  });

  test("writes atomically and leaves no temporary file", async () => {
    const { dataRoot } = await testPlatform();
    const file = path.join(dataRoot, "folder", "session.bin");
    await writeAtomic(file, Buffer.from("one"));
    await writeAtomic(file, Buffer.from("two"));
    expect((await readFile(file)).toString()).toBe("two");
    expect(await readdir(path.dirname(file))).toEqual(["session.bin"]);
  });

  test.skipIf(process.platform === "win32")("only the user can read the files and folders", async () => {
    const { dataRoot } = await testPlatform();
    const file = path.join(dataRoot, "folder", "session.bin");
    await writeAtomic(file, Buffer.from("x"));
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("removes the temporary file when the rename fails", async () => {
    const { dataRoot } = await testPlatform();
    const target = path.join(dataRoot, "session.bin");
    await writeAtomic(path.join(target, "occupant"), Buffer.from("x"));
    await expect(writeAtomic(target, Buffer.from("y"))).rejects.toThrow();
    expect(await readdir(dataRoot)).toEqual(["session.bin"]);
  });
});
