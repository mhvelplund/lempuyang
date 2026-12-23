import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { Keyring } from "../src/platform/keyring.js";

const keyring = new Keyring(`lempuyang-test-${randomUUID()}`, "The system keyring isn't available");
const names = ["credentials:demo:default", "key:demo:default"];

afterEach(async () => {
  for (const name of names) await keyring.delete(name);
});

describe("system keyring", () => {
  test("returns an entry with a 64-byte seed unchanged", async () => {
    const totp = { secret: "A".repeat(103), digits: 8, period: 300, algorithm: "SHA512" };
    const entry = JSON.stringify({ username: "someone@example.com", password: "p".repeat(64), totp });
    await keyring.set(names[0]!, entry);
    expect((await keyring.get(names[0]!)) === entry).toBe(true);
  });

  test("set, get, list and delete", async () => {
    expect(await keyring.get(names[0]!)).toBeNull();
    await keyring.set(names[0]!, "first-secret");
    await keyring.set(names[1]!, "second-secret");
    expect((await keyring.get(names[0]!)) === "first-secret").toBe(true);

    const listed = await keyring.list();
    expect(listed.sort()).toEqual(names);
    expect(JSON.stringify(listed).includes("secret")).toBe(false);

    expect(await keyring.delete(names[0]!)).toBe(true);
    expect(await keyring.delete(names[0]!)).toBe(false);
  });
});
