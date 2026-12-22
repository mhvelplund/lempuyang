import type { Browser, BrowserContext, Page } from "playwright";
import { ApiBase, bindInstance, type Credentials } from "./api-base.js";
import type { CreateApiOptions } from "./create-api.js";
import { HumanActionRequiredError, LoginFailedError, RateLimitedError } from "./errors.js";
import { LoginHuman, type HumanPrompts } from "./human.js";
import { redact } from "./redact.js";
import { keepSiteState, type StorageState } from "./site-state.js";
import type { StoredCredentials } from "./store/account.js";
import { nextCode } from "./totp.js";

export interface OpenedPage {
  page: Page;
  limited: Promise<never>;
}

export interface LoginInput {
  browser: Browser;
  implementation: new () => ApiBase;
  options: CreateApiOptions;
  credentials: StoredCredentials;
  /** Tells accounts apart, so that no TOTP code is used twice. */
  accountId: string;
  prompts?: HumanPrompts | undefined;
  /** Time allowed for the user. */
  humanTimeoutMs?: number | undefined;
  previous: StorageState | null;
  openPage(context: BrowserContext): Promise<OpenedPage>;
  waitForTurn(): Promise<void>;
}

// The protected members the framework itself calls.
export interface ApiInternals {
  login(page: Page, credentials: Credentials): Promise<void>;
  isLoggedOut(page: Page): Promise<boolean>;
}

/** A context for one login, started from the last known state. */
export function loginContext({ browser, options, previous }: Pick<LoginInput, "browser" | "options" | "previous">) {
  // <dc separate-login-context/>
  return browser.newContext({
    ...options.context,
    baseURL: options.baseURL,
    ...(previous && { storageState: previous }),
  });
}

/** A new instance bound to the login page, with what login() is given and what it can reach. */
export function loginInstance(
  input: Omit<LoginInput, "credentials"> & { credentials: StoredCredentials | null },
  page: Page,
  context: BrowserContext,
) {
  const { implementation, options, credentials } = input;
  const instance = new implementation();
  const api = instance as unknown as ApiInternals;
  const human = new LoginHuman({
    site: options.site,
    account: options.account ?? "default",
    isLoggedOut: () => api.isLoggedOut(page),
    ...(input.prompts && { prompts: input.prompts }),
    ...(input.humanTimeoutMs !== undefined && { timeoutMs: input.humanTimeoutMs }),
  });
  bindInstance(instance, { page, context, waitForTurn: input.waitForTurn, human });
  /** Codes made from the seed, so that errors can be cleaned of them. */
  const issued: string[] = [];
  let given: Credentials | null = null;
  if (credentials) {
    const { username, password, totp } = credentials;
    // login() gets codes, never the seed.
    given = {
      username,
      password,
      ...(totp && {
        totp: async () => {
          const code = await nextCode(input.accountId, totp);
          issued.push(code);
          return code;
        },
      }),
    };
  }
  return { api, human, issued, given };
}

/** An error's message with every secret of this login removed. */
export function cleanMessage(
  error: unknown,
  credentials: StoredCredentials | null,
  login: ReturnType<typeof loginInstance> | undefined,
): string {
  const { username = "", password = "", totp } = credentials ?? {};
  const secrets = [username, password, totp?.secret ?? "", ...(login?.issued ?? []), ...(login?.human.codes ?? [])];
  return redact(error instanceof Error ? error.message : String(error), secrets);
}

export async function captureState(context: BrowserContext, options: CreateApiOptions): Promise<StorageState> {
  // <dc no-state-path/>
  const state = await context.storageState({ indexedDB: true });
  return keepSiteState(state, [new URL(options.baseURL).hostname, ...(options.sessionHosts ?? [])]);
}

export async function performLogin(input: LoginInput): Promise<StorageState> {
  const { options, credentials } = input;
  let login: ReturnType<typeof loginInstance> | undefined;
  let context: BrowserContext | undefined;
  try {
    context = await loginContext(input);
    const { page, limited } = await input.openPage(context);
    login = loginInstance(input, page, context);
    const { api, given } = login;

    const signIn = async () => {
      await api.login(page, given!);
      await page.goto(options.startPath ?? "/");
      if (await api.isLoggedOut(page)) {
        throw new LoginFailedError("rejected", "Still signed out after logging in.");
      }
    };
    await Promise.race([limited, signIn()]);
    // A login() that swallowed the failed load ends here.
    await Promise.race([limited, undefined]);
    return await captureState(context, options);
  } catch (error) {
    if (error instanceof RateLimitedError) throw error;
    // <dc redact-login-errors>
    const reason = error instanceof LoginFailedError ? error.reason : "error";
    const clean = cleanMessage(error, credentials, login);
    if (error instanceof HumanActionRequiredError) throw new HumanActionRequiredError(error.need, clean);
    throw new LoginFailedError(reason, clean);
    // </dc redact-login-errors>
  } finally {
    login?.human.dispose();
    await context?.close().catch(() => {});
  }
}
