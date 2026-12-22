import { describe, expect, test } from "vitest";
import { redact } from "../src/redact.js";
import { keepSiteState, type StorageState } from "../src/site-state.js";

const cookie = (domain: string) => ({
  name: domain, value: "v", domain, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const,
});
const origin = (url: string) => ({ origin: url, localStorage: [{ name: "k", value: "v" }] });

describe("keepSiteState", () => {
  const state = {
    cookies: ["app.acme.example", ".app.acme.example", ".acme.example", "acme.example", ".other.example", ".cme.example", "xapp.acme.example"].map(cookie),
    origins: ["https://app.acme.example", "http://app.acme.example:8080", "https://acme.example", "https://other.example"].map(origin),
    credentials: [{ privateKey: "secret" }],
  } as unknown as StorageState;

  test("keeps only what the host would see", () => {
    const kept = keepSiteState(state, ["app.acme.example"]);
    expect(kept.cookies.map((c) => c.domain)).toEqual(["app.acme.example", ".app.acme.example", ".acme.example"]);
    expect(kept.origins.map((o) => o.origin)).toEqual(["https://app.acme.example", "http://app.acme.example:8080"]);
    expect(Object.keys(kept)).toEqual(["cookies", "origins"]);
    expect(kept.cookies[0]).toEqual(cookie("app.acme.example"));
    expect(kept.origins[0]).toEqual(origin("https://app.acme.example"));
  });

  test("treats 127.0.0.1 and localhost as different hosts", () => {
    const local = { cookies: ["127.0.0.1", "localhost"].map(cookie), origins: [origin("http://localhost:1"), origin("http://127.0.0.1:1")] };
    const kept = keepSiteState(local, ["127.0.0.1"]);
    expect(kept.cookies.map((c) => c.domain)).toEqual(["127.0.0.1"]);
    expect(kept.origins.map((o) => o.origin)).toEqual(["http://127.0.0.1:1"]);
  });
});

describe("redact", () => {
  test("removes plain, JSON-escaped and URL-encoded forms", () => {
    const secret = 'pa"ss word';
    const text = `a ${secret} b ${JSON.stringify(secret)} c ${encodeURIComponent(secret)}`;
    expect(redact(text, [secret])).toBe('a [redacted] b "[redacted]" c [redacted]');
  });

  test("removes the form-encoded form", () => {
    expect(redact("?password=p%40ss+word", ["p@ss word"])).toBe("?password=[redacted]");
  });

  test("replaces the longest secret first", () => {
    expect(redact("abcdef abc", ["abc", "abcdef"])).toBe("[redacted] [redacted]");
  });

  test("an empty secret changes nothing", () => {
    expect(redact("text", [""])).toBe("text");
  });
});
