import { expect, test } from "vitest";
import { ApiBase } from "../src/api-base.js";
import { wrap, type CallRunner } from "../src/create-api.js";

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
  // @ts-expect-error authenticate takes no options yet
  void api.authenticate({ headed: true });
  void needs;
}

test("the wrapper satisfies the interface", async () => {
  const greeter: Greeter = wrap(Impl, runner);
  expect(await greeter.greet("you")).toBe("hi you");
});
