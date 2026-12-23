import type { BrowserContextOptions, LaunchOptions } from "playwright";
import { ApiBase } from "./api-base.js";
import { cachePolicy, type CachedOptions } from "./cached.js";
import { runCall, type CallControl } from "./call.js";
import { LempuyangError } from "./errors.js";
import type { HumanPrompts } from "./human.js";
import { defaultPlatform, type Platform } from "./platform/index.js";
import { isReplaySafe } from "./replay-safe.js";
import { abandonable, registerControl } from "./scoped.js";
import { SessionManager } from "./session.js";
import { AccountStore } from "./store/account.js";
import { ResultCache } from "./store/result-cache.js";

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
  /** Where @cached results are kept. Default "cache" in the account's data folder. */
  cacheDir?: string;
  /** The command the user runs to sign in. Set it to sign in only in a visible window. */
  manualSignIn?: string;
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

export interface ApiCache<A> {
  /** Everything, one method's results, or the result for these arguments. */
  invalidate<K extends keyof A & string>(
    method?: K,
    ...args: A[K] extends (...args: infer P) => any ? P | [] : never
  ): Promise<void>;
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
  invalidate(method: string | undefined, args: unknown[]): Promise<void>;
  authenticate(options?: AuthenticateOptions): Promise<void>;
  close(): Promise<void>;
}

const RESERVED = ["authenticate", "close", "invalidate"];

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

type Api<T> = ApiMethods<T> & ApiSession & ApiCache<ApiMethods<T>>;

/** The options of each @cached method, by name. */
function cachedMethods(implementation: new () => ApiBase): Map<string, CachedOptions> {
  const found = new Map<string, CachedOptions>();
  for (const name of publicMethods(implementation)) {
    const method: Function = (implementation.prototype as any)[name];
    const policy = cachePolicy(method);
    if (!policy) continue;
    // <dc cached-needs-replay-safe>
    if (!isReplaySafe(method)) {
      throw new LempuyangError(`${implementation.name}.${name} is @cached, so it must also be @replaySafe.`);
    }
    // </dc cached-needs-replay-safe>
    if (policy.maxAgeMs !== undefined && !(policy.maxAgeMs > 0)) {
      throw new LempuyangError(`${implementation.name}.${name} needs a maxAgeMs above zero.`);
    }
    found.set(name, policy);
  }
  return found;
}

function warnNotCached(error: unknown): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  process.emitWarning(`lempuyang couldn't cache a result${code ? ` (${code})` : ""}.`);
}

export function wrap<T extends ApiBase>(implementation: new () => T, runner: CallRunner): Api<T> {
  const names = publicMethods(implementation);
  rejectFunctionFields(implementation);
  const members = new Map<string | symbol, Function>(
    names.map((name) => [name, (...args: unknown[]) => runner.run(name, args)]),
  );
  members.set("authenticate", (options?: AuthenticateOptions) => runner.authenticate(options));
  members.set("close", () => runner.close());
  members.set("invalidate", (method?: string, ...args: unknown[]) => runner.invalidate(method, args));
  members.set(Symbol.asyncDispose, () => runner.close());
  const target = Object.freeze(Object.create(null) as object);
  return new Proxy(target, { get: (_target, property) => members.get(property) }) as Api<T>;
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
  if (options.cacheDir === "") throw new LempuyangError("cacheDir can't be empty.");
  if (options.manualSignIn === "") throw new LempuyangError("manualSignIn can't be empty.");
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
): Promise<Api<T>> {
  validate(options);
  const account = new AccountStore(platform, options.site, options.account ?? "default");
  const session = new SessionManager(implementation, options, account);
  const policies = cachedMethods(implementation);
  const cache = new ResultCache(account, options);

  // <dc cache-outside-the-call>
  async function call(name: string, args: unknown[], control?: CallControl): Promise<unknown> {
    const policy = policies.get(name);
    if (!policy) return runCall(session, implementation, options, name, args, control);
    const hit = await cache.read(name, args, policy);
    if (hit) return hit.value;
    const asGiven = structuredClone(args);
    const since = cache.revision;
    let usedKey: Buffer | undefined;
    const value = await runCall(session, implementation, options, name, args, control, (key) => (usedKey = key));
    if (value !== null && value !== undefined && usedKey) {
      try {
        // <dc cache-with-verified-key>
        const key = await session.verifiedKey(usedKey);
        if (key) await cache.write(name, asGiven, policy, value, key, since);
        // </dc cache-with-verified-key>
      } catch (error) {
        warnNotCached(error);
      }
    }
    return value;
  }
  // </dc cache-outside-the-call>

  async function invalidate(method: string | undefined, args: unknown[]): Promise<void> {
    if (method === undefined) return cache.remove();
    const policy = policies.get(method);
    if (!policy) throw new LempuyangError(`"${method}" isn't a @cached method.`);
    await cache.remove(method, args, policy);
  }

  const make = (control?: CallControl) =>
    wrap(implementation, {
      run: (name, args) => session.run(() => call(name, args, control)),
      invalidate: (method, args) => session.run(() => invalidate(method, args)),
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
): Promise<Api<T>> {
  return createApiWith(implementation, options, defaultPlatform());
}
