import { describe, expect, test } from "vitest";
import { ApiBase } from "../src/api-base.js";
import { createApiWith, wrap, type CallRunner } from "../src/create-api.js";
import { isReplaySafe, replaySafe } from "../src/replay-safe.js";
import { testPlatform } from "./helpers.js";

class Parent extends ApiBase {
  protected async login() {}
  protected async isLoggedOut() {
    return false;
  }
  @replaySafe
  async inherited(a: number) {
    return a;
  }
  @replaySafe
  async overridden() {}
}

class Child extends Parent {
  field = 1;
  get accessor() {
    return 1;
  }
  async own(a: string, b: string) {
    return a + b;
  }
  override async overridden() {}
  readPage() {
    return this.page;
  }
  readContext() {
    return this.context;
  }
}

function fakeRunner() {
  const calls: unknown[] = [];
  const runner: CallRunner = {
    run: async (name, args) => (calls.push([name, args]), name),
    invalidate: async (name, args) => void calls.push(["invalidate", name, args]),
    authenticate: async () => void calls.push("authenticate"),
    close: async () => void calls.push("close"),
  };
  return { runner, calls };
}

describe("wrapper", () => {
  test("own and inherited methods reach the runner", async () => {
    const { runner, calls } = fakeRunner();
    const api = wrap(Child, runner);
    expect(await api.own("x", "y")).toBe("own");
    expect(await api.inherited(3)).toBe("inherited");
    await api.authenticate();
    expect(calls).toEqual([["own", ["x", "y"]], ["inherited", [3]], "authenticate"]);
  });

  test("awaiting the wrapper gives the wrapper, and everything else is undefined", async () => {
    const api = wrap(Child, fakeRunner().runner);
    expect((await (async () => api)()) === api).toBe(true);
    const record = api as unknown as Record<string, unknown>;
    for (const name of ["then", "login", "isLoggedOut", "headlessLogin", "waitForTurn", "constructor", "page", "field", "accessor", "toString", "unknown"]) {
      expect(record[name], name).toBeUndefined();
    }
  });

  test("a method called then is not exposed", () => {
    class Thenable extends Parent {
      async then() {}
    }
    expect((wrap(Thenable, fakeRunner().runner) as unknown as Record<string, unknown>)["then"]).toBeUndefined();
  });

  test.each(["authenticate", "close"])("defining %s throws and names it", (name) => {
    class Base extends Parent {}
    Object.defineProperty(Base.prototype, name, { value: async () => {} });
    class Sub extends Base {}
    expect(() => wrap(Sub, fakeRunner().runner)).toThrow(`"${name}"`);
  });

  class AsyncArrow extends Parent {
    getX = async () => 1;
  }
  class PlainArrow extends Parent {
    getX = () => Promise.resolve(1);
  }
  class Assigned extends Parent {
    getX: () => Promise<number>;
    constructor() {
      super();
      this.getX = async () => 1;
    }
  }
  class Shadowing extends Parent {
    override inherited = async () => 1;
  }

  test.each<[new () => Parent, string]>([
    [AsyncArrow, "getX"],
    [PlainArrow, "getX"],
    [Assigned, "getX"],
    [Shadowing, "inherited"],
  ])("a function in a field of %o throws and names it", (implementation, name) => {
    expect(() => wrap(implementation, fakeRunner().runner)).toThrow(`field "${name}"`);
  });

  test("data fields and private # functions are accepted", async () => {
    class Allowed extends Parent {
      selector = "tbody tr";
      options = { limit: 1 };
      #double = (a: number) => a * 2;
      async use() {
        return this.#double(1);
      }
    }
    expect(await wrap(Allowed, fakeRunner().runner).use()).toBe("use");
  });

  test.each(["readPage", "readContext"] as const)("%s on an object made with new mentions createApi()", (name) => {
    expect(() => new Child()[name]()).toThrow("createApi()");
  });

  test("replay-safe marks follow the function", () => {
    expect(isReplaySafe(Child.prototype.inherited)).toBe(true);
    expect(isReplaySafe(Child.prototype.overridden)).toBe(false);
    expect(isReplaySafe(Parent.prototype.overridden)).toBe(true);
    expect(isReplaySafe(Child.prototype.own)).toBe(false);
  });

  test("await using closes", async () => {
    const { runner, calls } = fakeRunner();
    {
      await using _api = wrap(Child, runner);
    }
    expect(calls).toEqual(["close"]);
  });

  test.each([
    [{ site: "", baseURL: "https://a.example" }],
    [{ site: "a", account: "", baseURL: "https://a.example" }],
    [{ site: "a", baseURL: "not a url" }],
    [{ site: "a", baseURL: "ftp://a.example" }],
    [{ site: "a", baseURL: "https://a.example", sessionHosts: ["https://b.example"] }],
    [{ site: "a", baseURL: "https://a.example", sessionHosts: ["b.example:80"] }],
    [{ site: "a", baseURL: "https://a.example", sessionHosts: [""] }],
  ])("rejects invalid options %j", async (options) => {
    await expect(createApiWith(Child, options, await testPlatform())).rejects.toThrow(/site|account|baseURL|sessionHosts/);
  });
});
