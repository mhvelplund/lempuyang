import { expect, test } from "vitest";
import { z } from "zod";
import { ApiBase } from "../src/api-base.js";
import { wrap, type ApiCache, type CallRunner, type createApi } from "../src/create-api.js";
import { describeTools } from "../src/mcp/describe-tools.js";
import type { serveMcp } from "../src/mcp/serve.js";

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

const runner: CallRunner = {
  run: async () => "hi you",
  invalidate: async () => {},
  authenticate: async () => {},
  close: async () => {},
};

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

// Checked by the build; never run.
export async function cacheTypes(make: typeof createApi, serve: typeof serveMcp): Promise<void> {
  const api = await make(Impl, { site: "a", baseURL: "https://a.example" });
  void api.invalidate();
  void api.invalidate("greet");
  void api.invalidate("greet", "you");
  // @ts-expect-error a method the API doesn't have
  void api.invalidate("shout");
  // @ts-expect-error a wrong argument type
  void api.invalidate("greet", 1);
  const tools = describeTools<Greeter & ApiCache<Greeter>>()({
    hello: {
      description: "",
      effect: "reads",
      input: z.object({}),
      call: async (scoped) => {
        await scoped.invalidate("greet");
        return scoped.greet("you");
      },
    },
  });
  void serve(api, tools, { name: "test" });
}
