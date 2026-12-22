import { expect, test } from "vitest";
import { z } from "zod";
import { ApiBase } from "../src/api-base.js";
import { wrap, type CallRunner } from "../src/create-api.js";
import { describeTools } from "../src/mcp/describe-tools.js";

interface Greeter {
  greet(name: string): Promise<string>;
}
interface NeedsPlain {
  plain(): string;
}

class Impl extends ApiBase implements Greeter {
  protected async login() {}
  protected async isLoggedOut() {
    return false;
  }
  async greet(name: string) {
    return `hi ${name}`;
  }
  plain() {
    return "plain";
  }
}

const runner: CallRunner = { run: async () => "hi you", authenticate: async () => {}, close: async () => {} };

// Checked by the build; never run.
export function rejectedByTheCompiler(): void {
  const api = wrap(Impl, runner);
  // @ts-expect-error a method that doesn't return a promise can't be called
  api.plain();
  // @ts-expect-error nor satisfy an interface that needs it
  const needs: NeedsPlain = api;
  // @ts-expect-error login is not part of the wrapper
  api.login;
  void api.authenticate({ headed: true, timeoutMs: 1000 });
  void needs;
}

test("the wrapper satisfies the interface", async () => {
  const greeter: Greeter = wrap(Impl, runner);
  expect(await greeter.greet("you")).toBe("hi you");
});

// Checked by the build; never run.
export function toolsRejectedByTheCompiler(): void {
  const input = z.object({ name: z.string() });
  describeTools<Greeter>()({
    right: { description: "", effect: "reads", input, call: (api, { name }) => api.greet(name) },
  });
  describeTools<Greeter>()({
    // @ts-expect-error a wrong argument
    wrong: { description: "", effect: "reads", input, call: (api, { name }) => api.greet(name.length) },
  });
  describeTools<Greeter>()({
    // @ts-expect-error a method the API doesn't have
    unknown: { description: "", effect: "reads", input, call: (api) => api.shout() },
  });
  describeTools<Greeter>()({
    // @ts-expect-error effect is required
    silent: { description: "", input, call: (api, { name }) => api.greet(name) },
  });
}
