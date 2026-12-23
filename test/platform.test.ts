import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { defaultPlatform } from "../src/platform/index.js";
import { linuxDataRoot } from "../src/platform/linux.js";

describe("the Linux data folder", () => {
  const fallback = path.posix.join("/home/ann", ".local/share/lempuyang");

  test("follows an absolute XDG_DATA_HOME", () => {
    expect(linuxDataRoot({ XDG_DATA_HOME: "/data/ann" }, "/home/ann")).toBe("/data/ann/lempuyang");
  });

  test.each([
    ["missing", {}],
    ["empty", { XDG_DATA_HOME: "" }],
    ["relative", { XDG_DATA_HOME: "data" }],
  ])("ignores a %s XDG_DATA_HOME", (_name, env) => {
    expect(linuxDataRoot(env, "/home/ann")).toBe(fallback);
  });
});

describe.skipIf(process.platform !== "linux")("the Linux platform", () => {
  async function temporary(parent: string) {
    const folder = await mkdtemp(path.join(parent, "lempuyang-test-"));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    return folder;
  }

  async function environment(runtimeParent: string) {
    vi.stubEnv("XDG_DATA_HOME", await temporary(tmpdir()));
    vi.stubEnv("XDG_RUNTIME_DIR", await temporary(runtimeParent));
    onTestFinished(() => void vi.unstubAllEnvs());
    return defaultPlatform();
  }

  test("uses the vault once there is one, without starting again", async () => {
    const platform = await environment("/dev/shm");
    await platform.vault!.create("a long test passphrase");
    await platform.secrets.set("key:demo:default", "secret");
    expect(await platform.vault!.list()).toEqual(["key:demo:default"]);
    expect((await platform.secrets.get("key:demo:default")) === "secret").toBe(true);
  });

  test("won't write the key to a disk", async () => {
    // The home folder is on a disk, unlike /tmp on some systems.
    const platform = await environment(process.cwd());
    await expect(platform.vault!.create("a long test passphrase")).rejects.toThrow(/memory/);
    expect(await platform.vault!.exists()).toBe(false);
  });

  test("says how to keep a missing runtime folder", async () => {
    const platform = await environment("/dev/shm");
    vi.stubEnv("XDG_RUNTIME_DIR", "/dev/shm/lempuyang-no-such-folder");
    await expect(defaultPlatform().vault!.create("a long test passphrase")).rejects.toThrow(/loginctl enable-linger/);
    await expect(stat(path.join(platform.dataRoot, "vault"))).rejects.toThrow();
  });
});
