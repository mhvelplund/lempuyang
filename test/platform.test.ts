import path from "node:path";
import { describe, expect, test } from "vitest";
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
