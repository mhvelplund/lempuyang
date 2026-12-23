// The one test that contacts a real site: a public practice site, with the account it publishes.
import type { Page } from "playwright";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from "vitest";
import { ProductApiImpl, productSite } from "../../examples/web-scraping-dev/product-api.js";
import { runCli } from "../../src/cli/main.js";
import { createApi } from "../../src/create-api.js";
import { LoginFailedError, type Credentials } from "../../src/index.js";
import { defaultPlatform } from "../../src/platform/index.js";
import { AccountStore } from "../../src/store/account.js";

const USERNAME = "user123";
const PASSWORD = "password";
const WRONG_PASSWORD = "not-the-password-7319";

const platform = defaultPlatform();
const account = `e2e-${randomUUID()}`;
const wrongAccount = `e2e-${randomUUID()}`;
let logins = 0;

class Counted extends ProductApiImpl {
  protected override async login(page: Page, credentials: Credentials): Promise<void> {
    logins += 1;
    await super.login(page, credentials);
  }
}

async function cli(name: string, args: string[], ...answers: string[]) {
  const output: string[] = [];
  const next = () => Promise.resolve(answers.shift() ?? "");
  const print = (line: string) => void output.push(line);
  const terminal = { ask: next, askHidden: next, print, printError: print };
  const code = await runCli(["credentials", ...args, productSite.site, "--account", name], platform, terminal);
  return { code, output: output.join("\n") };
}

async function open(name = account) {
  const api = await createApi(Counted, { ...productSite, account: name });
  onTestFinished(() => api.close());
  return api;
}

beforeAll(async () => {
  expect(await cli(account, ["set"], USERNAME, PASSWORD)).toMatchObject({ code: 0 });
  expect(await cli(wrongAccount, ["set"], USERNAME, WRONG_PASSWORD)).toMatchObject({ code: 0 });
});

afterAll(async () => {
  await cli(account, ["delete"]);
  await cli(wrongAccount, ["delete"]);
});

describe("web-scraping.dev", () => {
  test("signs in once and reads the account and the products", async () => {
    const api = await open();
    expect(await api.getAccountName()).toBe("User123");

    const first = await api.getProducts();
    expect(first.page).toBe(1);
    expect(first.pages).toBeGreaterThan(1);
    expect(first.total).toBeGreaterThan(first.products.length);
    expect(first.products.find((product) => product.id === 1)?.name).toBe("Box of Chocolate Candy");
    for (const product of first.products) expect(product.price).toBeGreaterThan(0);

    const second = await api.getProducts(2);
    const ids = new Set(first.products.map((product) => product.id));
    expect(second.products.length).toBeGreaterThan(0);
    expect(second.products.filter((product) => ids.has(product.id))).toEqual([]);

    const details = await api.getProduct(1);
    expect(details?.name).toBe("Box of Chocolate Candy");
    expect(details?.price).toBeGreaterThan(0);
    expect(details?.description).not.toBe("");
    expect(Object.keys(details?.features ?? {}).length).toBeGreaterThan(0);

    expect(await api.getProduct(999999)).toBeNull();
    expect(logins).toBe(1);
  });

  test("a new API object reuses the saved session", async () => {
    logins = 0;
    const api = await open();
    expect(await api.getAccountName()).toBe("User123");
    expect(logins).toBe(0);
  });

  test("an ended session costs exactly one login", async () => {
    const store = new AccountStore(platform, productSite.site, account);
    const state = await store.loadSession();
    const auth = state?.cookies.filter((cookie) => cookie.name === "auth") ?? [];
    expect(auth.length).toBe(1);
    auth[0]!.value = "ended";
    await store.saveSession((await store.getKey())!, state!);
    logins = 0;
    const api = await open();
    expect(await api.getAccountName()).toBe("User123");
    expect(logins).toBe(1);
  });

  test("a wrong password is rejected after one attempt, without quoting it", async () => {
    logins = 0;
    const api = await open(wrongAccount);
    const error = await api.getAccountName().then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(LoginFailedError);
    expect((error as LoginFailedError).reason).toBe("rejected");
    expect((error as LoginFailedError).message.includes(WRONG_PASSWORD)).toBe(false);
    expect(logins).toBe(1);
  });
});
