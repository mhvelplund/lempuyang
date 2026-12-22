import type { BrowserContextOptions, LaunchOptions } from "playwright";
import { ApiBase } from "./api-base.js";
import { runCall, type CallControl } from "./call.js";
import { LempuyangError } from "./errors.js";
import type { HumanPrompts } from "./human.js";
import { defaultPlatform, type Platform } from "./platform/index.js";
import { abandonable, registerControl } from "./scoped.js";
import { SessionManager } from "./session.js";
import { AccountStore } from "./store/account.js";

export interface CreateApiOptions {
  /** Keyring name for the site, such as "acme". */
  site: string;
  /** Default "default". */
  account?: string;
  baseURL: string;
  /** Default "/". Must need a login. */
  startPath?: string;
  /** Other hosts whose login data to keep. Default none. */
  sessionHosts?: string[];
  /** Time between page loads. Default 1000. */
  minPageIntervalMs?: number;
  /** How to reach the user. Default none. */
  prompts?: HumanPrompts;
  /** Passed to Playwright. */
  launch?: LaunchOptions;
  context?: Omit<BrowserContextOptions, "storageState" | "baseURL">;
}

export interface ApiSession extends AsyncDisposable {
  authenticate(options?: AuthenticateOptions): Promise<void>;
  close(): Promise<void>;
}

export interface AuthenticateOptions {
  /** Log in in a visible window. A fallback for development. */
  headed?: boolean;
  /** Time allowed for the user. */
  timeoutMs?: number;
}

// <dc omit-not-never/>
export type ApiMethods<T> = { [K in keyof T as T[K] extends (...args: any[]) => Promise<any> ? K : never]: T[K] };

export interface CallRunner {
  run(name: string, args: unknown[]): Promise<unknown>;
  authenticate(options?: AuthenticateOptions): Promise<void>;
  close(): Promise<void>;
}

const RESERVED = ["authenticate", "close"];

function publicMethods(implementation: new () => ApiBase): string[] {
  // <dc no-then/>
  const hidden = new Set([...Object.getOwnPropertyNames(ApiBase.prototype), "login", "isLoggedOut", "then"]);
  const methods = new Map<string, boolean>();
  for (
    let prototype = implementation.prototype;
    prototype && prototype !== ApiBase.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (RESERVED.includes(name)) {
        throw new LempuyangError(`${implementation.name} defines "${name}", which is reserved.`);
      }
      // The nearest definition wins.
      if (!methods.has(name)) {
        const value = Object.getOwnPropertyDescriptor(prototype, name)?.value;
        methods.set(name, !hidden.has(name) && typeof value === "function");
      }
    }
  }
  return [...methods].filter(([, exposed]) => exposed).map(([name]) => name);
}

// <dc no-function-fields>
function rejectFunctionFields(implementation: new () => ApiBase): void {
  const instance = new implementation();
  for (const name of Object.getOwnPropertyNames(instance)) {
    if (typeof Object.getOwnPropertyDescriptor(instance, name)?.value === "function") {
      throw new LempuyangError(
        `${implementation.name} has a function in the field "${name}". ` +
          `Write it as a method, or as #${name} if only the class uses it.`,
      );
    }
  }
}
// </dc no-function-fields>

export function wrap<T extends ApiBase>(implementation: new () => T, runner: CallRunner): ApiMethods<T> & ApiSession {
  const names = publicMethods(implementation);
  rejectFunctionFields(implementation);
  const members = new Map<string | symbol, Function>(
    names.map((name) => [name, (...args: unknown[]) => runner.run(name, args)]),
  );
  members.set("authenticate", (options?: AuthenticateOptions) => runner.authenticate(options));
  members.set("close", () => runner.close());
  members.set(Symbol.asyncDispose, () => runner.close());
  const target = Object.freeze(Object.create(null) as object);
  return new Proxy(target, { get: (_target, property) => members.get(property) }) as ApiMethods<T> & ApiSession;
}

function isHost(value: string): boolean {
  try {
    return new URL(`http://${value}`).hostname === value.toLowerCase();
  } catch {
    return false;
  }
}

function validate(options: CreateApiOptions): void {
  if (!options.site) throw new LempuyangError("site can't be empty.");
  if (options.account === "") throw new LempuyangError("account can't be empty.");
  if (!/^https?:$/.test(URL.parse(options.baseURL)?.protocol ?? "")) {
    throw new LempuyangError("baseURL must be an http or https URL.");
  }
  if (options.sessionHosts?.some((host) => !isHost(host))) {
    throw new LempuyangError("sessionHosts entries must be host names, without scheme, port or path.");
  }
}

export async function createApiWith<T extends ApiBase>(
  implementation: new () => T,
  options: CreateApiOptions,
  platform: Platform,
): Promise<ApiMethods<T> & ApiSession> {
  validate(options);
  const account = new AccountStore(platform, options.site, options.account ?? "default");
  const session = new SessionManager(implementation, options, account);
  const make = (control?: CallControl) =>
    wrap(implementation, {
      run: (name, args) => session.run(() => runCall(session, implementation, options, name, args, control)),
      authenticate: (authentication) => session.run(() => session.authenticate(authentication)),
      close: () => session.close(),
    });
  const api = make();
  registerControl(api, {
    site: options.site,
    account: options.account ?? "default",
    prompts: options.prompts,
    signIn: (signal) =>
      abandonable(
        () =>
          session.run(async () => {
            await session.ready();
            await session.signIn();
          }),
        signal,
      ),
    scoped: (signal) => {
      let started = false;
      return { api: make({ signal, onStart: () => (started = true) }), started: () => started };
    },
  });
  return api;
}

export async function createApi<T extends ApiBase>(
  implementation: new () => T,
  options: CreateApiOptions,
): Promise<ApiMethods<T> & ApiSession> {
  return createApiWith(implementation, options, defaultPlatform());
}
