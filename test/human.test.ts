import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HumanActionRequiredError } from "../src/errors.js";
import { LoginHuman, type HumanPrompts, type HumanRequest } from "../src/human.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

const never = new Promise<never>(() => {});

function prompts(overrides: Partial<HumanPrompts> = {}) {
  const shown: HumanRequest[] = [];
  const asked: HumanRequest[] = [];
  const made: HumanPrompts = {
    showApproval: async (request) => void shown.push(request),
    askForCode: async (request) => {
      asked.push(request);
      return " 123456 ";
    },
    ...overrides,
  };
  return { prompts: made, shown, asked };
}

function human(given?: HumanPrompts, options: { timeoutMs?: number; isLoggedOut?: () => Promise<boolean> } = {}) {
  return new LoginHuman({
    site: "demo",
    account: "me",
    ...(given && { prompts: given }),
    isLoggedOut: async () => true,
    ...options,
  });
}

/** Lets the fake clock run until the work settles, and gives what it was rejected with. */
async function outcome(work: Promise<unknown>, ms: number): Promise<unknown> {
  const result = work.then(
    () => "resolved",
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([result, "pending"]);
}

const needs = (error: unknown) => (error instanceof HumanActionRequiredError ? error.need : error);

describe("waitForApproval", () => {
  test("waits until the page is signed in, asking once a second, then aborts the request", async () => {
    let signedOut = true;
    const isLoggedOut = vi.fn(async () => signedOut);
    const given = prompts();
    const done = human(given.prompts, { isLoggedOut }).waitForApproval("Approve it");
    expect(await outcome(done, 3000)).toBe("pending");
    expect(isLoggedOut.mock.calls.length).toBe(3);
    expect(given.shown[0]).toMatchObject({ site: "demo", account: "me", message: "Approve it" });
    expect(given.shown[0]!.expiresAt.getTime()).toBe(120_000);
    expect(given.shown[0]!.signal.aborted).toBe(false);
    signedOut = false;
    expect(await outcome(done, 1000)).toBe("resolved");
    expect(given.shown[0]!.signal.aborted).toBe(true);
  });

  test("goes on when a check fails, as during a navigation", async () => {
    let checks = 0;
    const isLoggedOut = async () => {
      if (++checks === 1) throw new Error("navigating");
      return false;
    };
    expect(await outcome(human(prompts().prompts, { isLoggedOut }).waitForApproval("m"), 2000)).toBe("resolved");
  });

  test("a prompt that never settles doesn't stop the wait", async () => {
    let signedOut = true;
    const done = human(prompts({ showApproval: () => never }).prompts, { isLoggedOut: async () => signedOut })
      .waitForApproval("m");
    signedOut = false;
    expect(await outcome(done, 1000)).toBe("resolved");
  });

  test("needs prompts", async () => {
    expect(needs(await outcome(human().waitForApproval("m"), 0))).toBe("approval");
  });

  test.each([
    ["the default", undefined, {}, 120_000],
    ["the login's limit", 5000, {}, 5000],
    ["the call's own limit", 5000, { timeoutMs: 2000 }, 2000],
  ])("gives up after %s", async (_name, timeoutMs, options, limit) => {
    const made = human(prompts().prompts, { ...(timeoutMs && { timeoutMs }) });
    const done = made.waitForApproval("m", options);
    expect(await outcome(done, limit - 1)).toBe("pending");
    expect(needs(await outcome(done, 1))).toBe("approval");
  });

  test("fails when the approval can't be shown, without the prompt's own words", async () => {
    const given = prompts({ showApproval: async () => Promise.reject(new Error("secret-detail")) });
    const error = await outcome(human(given.prompts).waitForApproval("m"), 1000);
    expect(needs(error)).toBe("approval");
    expect(String((error as Error).stack).includes("secret-detail")).toBe(false);
    expect((error as Error).cause).toBeUndefined();
  });

  test("shows only one approval in a login", async () => {
    const given = prompts();
    const made = human(given.prompts, { isLoggedOut: async () => false });
    expect(await outcome(made.waitForApproval("m"), 1000)).toBe("resolved");
    expect(needs(await outcome(made.waitForApproval("m"), 1000))).toBe("approval");
    expect(given.shown).toHaveLength(1);
  });
});

describe("askForCode", () => {
  test("trims the answer and records it", async () => {
    const given = prompts();
    const made = human(given.prompts);
    expect(await made.askForCode("Type the code")).toBe("123456");
    expect(made.codes).toEqual(["123456"]);
    expect(given.asked[0]!.message).toBe("Type the code");
    expect(given.asked[0]!.expiresAt.getTime()).toBe(300_000);
    expect(given.asked[0]!.signal.aborted).toBe(true);
  });

  test.each([
    ["no prompts", undefined],
    ["no way to ask", { showApproval: async () => {} }],
    ["a cancelled question", prompts({ askForCode: async () => null }).prompts],
    ["an empty answer", prompts({ askForCode: async () => "  " }).prompts],
    ["a failing prompt", prompts({ askForCode: async () => Promise.reject(new Error("secret-detail")) }).prompts],
  ])("needs a code with %s", async (_name, given) => {
    const error = await outcome(human(given).askForCode("m"), 0);
    expect(needs(error)).toBe("code");
    expect(String((error as Error).stack).includes("secret-detail")).toBe(false);
  });

  test("gives up when time runs out, and aborts the question", async () => {
    let signal: AbortSignal | undefined;
    const given = prompts({
      askForCode: (request) => {
        signal = request.signal;
        return never;
      },
    });
    const done = human(given.prompts, { timeoutMs: 2000 }).askForCode("m");
    expect(needs(await outcome(done, 2000))).toBe("code");
    expect(signal!.aborted).toBe(true);
  });

  test("dispose() ends an open question", async () => {
    const made = human(prompts({ askForCode: () => never }).prompts);
    const done = made.askForCode("m").catch((error: unknown) => error);
    made.dispose();
    expect(needs(await done)).toBe("code");
  });
});
