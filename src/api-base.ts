import type { BrowserContext, Locator, Page } from "playwright";
import { LempuyangError } from "./errors.js";
import { headlessLogin } from "./headless-login.js";

export interface Credentials {
  readonly username: string;
  readonly password: string;
}

export interface LoginForm {
  url: string;
  username: Locator;
  password: Locator;
  submit: Locator;
  /** Pressed after the username when the password is on a second screen. */
  next?: Locator;
  /** Visible when the site has refused the credentials. Makes failure faster and clearer. */
  rejected?: Locator;
  /** How long to wait for a result after submitting. Default 15 seconds. */
  timeoutMs?: number;
}

export interface InstanceBinding {
  page: Page;
  context: BrowserContext;
  waitForTurn(): Promise<void>;
}

const bindings = new WeakMap<ApiBase, InstanceBinding>();

export function bindInstance(instance: ApiBase, binding: InstanceBinding): void {
  bindings.set(instance, binding);
}

function bindingOf(instance: ApiBase): InstanceBinding {
  const binding = bindings.get(instance);
  if (!binding) {
    throw new LempuyangError("page and context exist only on objects made by createApi(), not by new.");
  }
  return binding;
}

export abstract class ApiBase {
  protected get page(): Page {
    return bindingOf(this).page;
  }

  protected get context(): BrowserContext {
    return bindingOf(this).context;
  }

  /** Wait for this site's next turn. Only needed before using context.request. */
  protected waitForTurn(): Promise<void> {
    return bindingOf(this).waitForTurn();
  }

  protected abstract login(page: Page, credentials: Credentials): Promise<void>;

  protected abstract isLoggedOut(page: Page): Promise<boolean>;

  protected headlessLogin(page: Page, credentials: Credentials, form: LoginForm): Promise<void> {
    return headlessLogin(page, credentials, form, () => this.isLoggedOut(page));
  }
}
