import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeTerminalPrompts, type PromptIO } from "../src/terminal-prompts.js";
import { APPROVAL_MESSAGE, type HumanRequest } from "../src/human.js";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  vi.useRealTimers();
});

function io(isTTY: boolean) {
  let written = "";
  const questions: { label: string; answer(text: string): void; cancel(): void }[] = [];
  const made: PromptIO = {
    output: { isTTY, write: (text: string) => ((written += text), true) },
    question: (label, signal) =>
      new Promise((resolve, reject) => {
        const cancel = () => reject(new Error("Cancelled."));
        signal.addEventListener("abort", cancel);
        questions.push({ label, answer: resolve, cancel });
      }),
  };
  return { io: made, questions, written: () => written };
}

function request(message = APPROVAL_MESSAGE, ms = 118_000) {
  const controller = new AbortController();
  const made: HumanRequest = {
    site: "demo",
    account: "default",
    message,
    expiresAt: new Date(Date.now() + ms),
    signal: controller.signal,
  };
  return { request: made, abort: () => controller.abort() };
}

const line = "demo wants you to approve this sign-in on your phone. Waiting... 1:58 left";

describe("showApproval", () => {
  test("rewrites the time left each second on a terminal, and ends the line on abort", async () => {
    const fake = io(true);
    const approval = request();
    await makeTerminalPrompts(fake.io).showApproval(approval.request);
    expect(fake.written()).toBe(`\r${line}`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.written().endsWith(`\r${line.replace("1:58", "1:57")}`)).toBe(true);
    approval.abort();
    const ended = fake.written();
    expect(ended.endsWith("\n")).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.written()).toBe(ended);
  });

  test("prints one line elsewhere", async () => {
    const fake = io(false);
    const approval = request();
    await makeTerminalPrompts(fake.io).showApproval(approval.request);
    await vi.advanceTimersByTimeAsync(3000);
    approval.abort();
    expect(fake.written()).toBe(`${line}\n`);
  });
});

describe("askForCode", () => {
  test("asks one question at a time, each naming its site", async () => {
    const fake = io(true);
    const prompts = makeTerminalPrompts(fake.io);
    const first = prompts.askForCode!(request("First code").request);
    const second = prompts.askForCode!(request("Second code").request);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.questions.map((q) => q.label)).toEqual(["demo: First code"]);
    fake.questions[0]!.answer("111111");
    expect(await first).toBe("111111");
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.questions.map((q) => q.label)).toEqual(["demo: First code", "demo: Second code"]);
    fake.questions[1]!.answer("222222");
    expect(await second).toBe("222222");
  });

  test("gives null for Ctrl+C and for an abort, and goes on to the next question", async () => {
    const fake = io(true);
    const prompts = makeTerminalPrompts(fake.io);
    const cancelled = prompts.askForCode!(request().request);
    await vi.advanceTimersByTimeAsync(0);
    fake.questions[0]!.cancel();
    expect(await cancelled).toBeNull();
    const aborted = request();
    const second = prompts.askForCode!(aborted.request);
    await vi.advanceTimersByTimeAsync(0);
    aborted.abort();
    expect(await second).toBeNull();
  });

  test("never asks a question that was aborted while it waited its turn", async () => {
    const fake = io(true);
    const prompts = makeTerminalPrompts(fake.io);
    const first = prompts.askForCode!(request().request);
    const waiting = request();
    const second = prompts.askForCode!(waiting.request);
    await vi.advanceTimersByTimeAsync(0);
    waiting.abort();
    fake.questions[0]!.answer("1");
    await first;
    expect(await second).toBeNull();
    expect(fake.questions).toHaveLength(1);
  });
});

test("an author's own message is shown above the standard line", async () => {
  const fake = io(false);
  await makeTerminalPrompts(fake.io).showApproval(request("Choose 42 on your phone.").request);
  expect(fake.written()).toBe(`demo: Choose 42 on your phone.\n${line}\n`);
});

test("the standard message isn't repeated", async () => {
  const fake = io(false);
  await makeTerminalPrompts(fake.io).showApproval(request(APPROVAL_MESSAGE).request);
  expect(fake.written()).toBe(`${line}\n`);
});
