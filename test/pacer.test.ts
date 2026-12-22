import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RateLimitedError } from "../src/errors.js";
import { Pacer, retryAtFrom } from "../src/pacing/pacer.js";

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
});

async function turns(pacer: Pacer, count: number) {
  const started: number[] = [];
  const all = Array.from({ length: count }, () => pacer.turn().then(() => started.push(Date.now() - 1_000_000)));
  await vi.runAllTimersAsync();
  await Promise.all(all);
  return started;
}

describe("pacer", () => {
  test("spaces turns by the interval", async () => {
    expect(await turns(new Pacer(1000), 5)).toEqual([0, 1000, 2000, 3000, 4000]);
  });

  test("with interval 0 nobody waits", async () => {
    expect(await turns(new Pacer(0), 5)).toEqual([0, 0, 0, 0, 0]);
  });

  test("ready() doesn't use up a turn", async () => {
    const pacer = new Pacer(1000);
    await pacer.ready();
    expect(await turns(pacer, 1)).toEqual([0]);
  });

  test("a turn waits out a back-off of 30 seconds or less", async () => {
    const pacer = new Pacer(0);
    pacer.limit(new Date(Date.now() + 30_000));
    expect(await turns(pacer, 1)).toEqual([30_000]);
  });

  test("a longer back-off fails at once and keeps the later time", async () => {
    const pacer = new Pacer(0);
    const retryAt = new Date(Date.now() + 31_000);
    pacer.limit(retryAt);
    pacer.limit(new Date(Date.now() + 1000));
    await expect(pacer.turn()).rejects.toMatchObject({ retryAt, mayHavePartlyCompleted: false });
    await expect(pacer.ready()).rejects.toThrow(RateLimitedError);
  });

  test("a load that couldn't be delayed pushes the next turn back", async () => {
    const pacer = new Pacer(1000);
    pacer.loaded();
    expect(await turns(pacer, 1)).toEqual([1000]);
  });
});

describe("retryAtFrom", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");

  test.each([
    ["5", now + 5000],
    ["Tue, 22 Dec 2026 12:05:00 GMT", now + 300_000],
    ["Tue Dec 22 12:05:00 2026", now + 300_000],
    ["Tue, 22 Dec 2026 11:00:00 GMT", now],
    ["soon", now + 60_000],
    ["Try 5", now + 60_000],
    ["-5", now + 60_000],
    ["", now + 60_000],
    [undefined, now + 60_000],
  ])("%j", (header, expected) => {
    expect(retryAtFrom(header, now).getTime()).toBe(expected);
  });

  test("an absurd number is still a valid date", () => {
    expect(Number.isNaN(retryAtFrom("9".repeat(30), now).getTime())).toBe(false);
  });
});
