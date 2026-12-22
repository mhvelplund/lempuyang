import type { Browser, BrowserContext, Page } from "playwright";
import { ApiBase, bindInstance, type Credentials } from "./api-base.js";
import type { CreateApiOptions } from "./create-api.js";
import { LoginFailedError, RateLimitedError } from "./errors.js";
import { redact } from "./redact.js";
import { keepSiteState, type StorageState } from "./site-state.js";

export interface OpenedPage {
  page: Page;
  limited: Promise<never>;
}

export interface LoginInput {
  browser: Browser;
  implementation: new () => ApiBase;
  options: CreateApiOptions;
  credentials: Credentials;
  previous: StorageState | null;
  openPage(context: BrowserContext): Promise<OpenedPage>;
  waitForTurn(): Promise<void>;
}

// The protected members the framework itself calls.
export interface ApiInternals {
  login(page: Page, credentials: Credentials): Promise<void>;
  isLoggedOut(page: Page): Promise<boolean>;
}

export async function performLogin(input: LoginInput): Promise<StorageState> {
  const { browser, implementation, options, credentials, previous } = input;
  let context: BrowserContext | undefined;
  try {
    // <dc separate-login-context/>
    context = await browser.newContext({
      ...options.context,
      baseURL: options.baseURL,
      ...(previous && { storageState: previous }),
    });
    const { page, limited } = await input.openPage(context);
    const instance = new implementation();
    bindInstance(instance, { page, context, waitForTurn: input.waitForTurn });
    const api = instance as unknown as ApiInternals;

    const signIn = async () => {
      await api.login(page, { username: credentials.username, password: credentials.password });
      await page.goto(options.startPath ?? "/");
      if (await api.isLoggedOut(page)) {
        throw new LoginFailedError("rejected", "Still signed out after logging in.");
      }
    };
    await Promise.race([limited, signIn()]);
    // A login() that swallowed the failed load ends here.
    await Promise.race([limited, undefined]);
    // <dc no-state-path/>
    const state = await context.storageState({ indexedDB: true });
    return keepSiteState(state, [new URL(options.baseURL).hostname, ...(options.sessionHosts ?? [])]);
  } catch (error) {
    if (error instanceof RateLimitedError) throw error;
    // <dc redact-login-errors>
    const reason = error instanceof LoginFailedError ? error.reason : "error";
    const message = error instanceof Error ? error.message : String(error);
    throw new LoginFailedError(reason, redact(message, [credentials.username, credentials.password]));
    // </dc redact-login-errors>
  } finally {
    await context?.close().catch(() => {});
  }
}
