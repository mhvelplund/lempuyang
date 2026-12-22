import type { BrowserContext, Locator, Page } from "playwright";
import { LempuyangError } from "./errors.js";
import { headlessLogin } from "./headless-login.js";
import type { Human, LoginHuman } from "./human.js";

export interface Credentials {
  readonly username: string;
  readonly password: string;
  /** Returns a code that hasn't been used yet. Absent when no seed is stored. */
  readonly totp?: () => Promise<string>;
}

/** A field for a code, and what sends it. Without `submit`, Enter is pressed. */
export interface CodeField {
  code: Locator;
  submit?: Locator;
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
  totp?: CodeField;
  /** A field for a code sent by SMS or email. */
  sentCode?: CodeField;
  /** Visible while the site waits for approval on a phone. */
  approval?: Locator;
  /** Visible when the site shows something only a person at a browser can do. */
  challenge?: Locator;
  /** How long to wait for a result after submitting. Default 15 seconds. */
  timeoutMs?: number;
}

export interface InstanceBinding {
  page: Page;
  context: BrowserContext;
  waitForTurn(): Promise<void>;
  /** Set only during a login. */
  human?: LoginHuman;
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

function humanOf(instance: ApiBase): LoginHuman {
  const { human } = bindingOf(instance);
  if (!human) throw new LempuyangError("this.human and headlessLogin() work only inside login().");
  return human;
}

export abstract class ApiBase {
  protected get page(): Page {
    return bindingOf(this).page;
  }

  protected get context(): BrowserContext {
    return bindingOf(this).context;
  }

  /** Reaches the user during login(). */
  protected get human(): Human {
    return humanOf(this);
  }

  /** Wait for this site's next turn. Only needed before using context.request. */
  protected waitForTurn(): Promise<void> {
    return bindingOf(this).waitForTurn();
  }

  protected abstract login(page: Page, credentials: Credentials): Promise<void>;

  protected abstract isLoggedOut(page: Page): Promise<boolean>;

  protected async headlessLogin(page: Page, credentials: Credentials, form: LoginForm): Promise<void> {
    await headlessLogin(page, credentials, form, humanOf(this), () => this.isLoggedOut(page));
  }
}
