import { chromium, type Browser, type BrowserContext } from "playwright";
import { bindInstance, type ApiBase } from "./api-base.js";
import type { AuthenticateOptions, CreateApiOptions } from "./create-api.js";
import { CredentialsMissingError, HumanActionRequiredError, LempuyangError, LoginFailedError, ManualSignInError } from "./errors.js";
import {
  captureState,
  loginContext,
  performLogin,
  type ApiInternals,
  type LoginInput,
  type OpenedPage,
} from "./login.js";
import { guardContext, guardPage } from "./pacing/page-guard.js";
import { Pacer } from "./pacing/pacer.js";
import { keepSiteState, type StorageState } from "./site-state.js";
import type { AccountStore, StoredCredentials } from "./store/account.js";
import { performVisibleLogin } from "./visible-login.js";

export interface Lease {
  context: BrowserContext;
  generation: number;
  freshLogin: boolean;
  /** The key that was current when this session was made. */
  key: Buffer;
  release(): Promise<void>;
}

interface Working {
  browser: Browser;
  context: BrowserContext;
  generation: number;
  state: StorageState;
  key: Buffer;
  leases: number;
  expired: boolean;
  /** Saved for a key that has since been replaced, so it may belong to another user. */
  stale?: boolean;
}

export class SessionManager {
  private current: Working | null = null;
  private pending: Promise<boolean> | null = null;
  /** Why no login may be tried until authenticate(). */
  private blocked: LoginFailedError | HumanActionRequiredError | null = null;
  private browser: Browser | undefined;
  private key: Buffer | undefined;
  private saving: Promise<void> = Promise.resolve();
  private readonly running = new Set<Promise<unknown>>();
  private closing: Promise<void> | null = null;
  private closed = false;
  private readonly pacer: Pacer;

  constructor(
    private readonly implementation: new () => ApiBase,
    private readonly options: CreateApiOptions,
    private readonly account: AccountStore,
  ) {
    this.pacer = new Pacer(options.minPageIntervalMs ?? 1000);
  }

  /** Runs a caller's work, so that close() can wait for it. */
  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(closedError());
    const result = work();
    this.running.add(result);
    const done = () => this.running.delete(result);
    result.then(done, done);
    return result;
  }

  async acquire(): Promise<Lease> {
    if (this.closed) throw closedError();
    let waited = false;
    let current = this.usable();
    while (!current) {
      waited = (await this.ensure()) || waited;
      current = this.usable();
    }
    // No await since the last check, so the context can't be closed in between.
    current.leases += 1;
    const leased = current;
    let released = false;
    return {
      context: leased.context,
      generation: leased.generation,
      freshLogin: waited,
      key: leased.key,
      release: async () => {
        if (released) return;
        released = true;
        leased.leases -= 1;
        await this.closeIfUnused(leased);
      },
    };
  }

  async loginAfter(generation: number): Promise<void> {
    this.markExpired(generation);
    await this.ensure();
  }

  markExpired(generation: number): void {
    // <dc generations/>
    if (this.current?.generation === generation) this.current.expired = true;
  }

  save(lease: Lease): Promise<void> {
    // <dc save-never-fails-a-call>
    return this.enqueueSave(async () => {
      const current = this.current;
      if (!current || current.stale || current.generation !== lease.generation) return;
      const captured = await lease.context.storageState({ indexedDB: true });
      if (this.current?.generation !== lease.generation) return;
      current.state = this.reduce(captured);
      await this.persist(current.state);
    });
    // </dc save-never-fails-a-call>
  }

  /** Writes run one at a time, so that an older one can't finish last. */
  private enqueueSave(work: () => Promise<void>): Promise<void> {
    this.saving = this.saving.then(work).catch(warnNotSaved);
    return this.saving;
  }

  private async persist(state: StorageState): Promise<void> {
    // <dc save-only-with-stored-key/>
    if (this.key && (await this.account.hasKey(this.key))) await this.account.saveSession(this.key, state);
  }

  /** The key, if it is still the stored one. */
  async verifiedKey(key: Buffer): Promise<Buffer | null> {
    return (await this.account.hasKey(key)) ? key : null;
  }

  async authenticate({ headed, timeoutMs }: AuthenticateOptions = {}): Promise<void> {
    while (this.pending) await this.pending.catch(() => {});
    this.blocked = null;
    await this.share(async () => {
      await this.prepare();
      return this.login({ headed, timeoutMs });
    });
  }

  // <dc sign-in-reads-saved-first>
  /** Uses the saved session if it still works, and otherwise logs in, even after a refused or missed login. */
  async signIn(): Promise<void> {
    // An attempt that only loaded the saved session has proved nothing, so it is checked below.
    while (this.pending) if (await this.pending) return;
    await this.share(async () => {
      const browser = await this.prepare();
      const saved = await this.account.loadSession();
      const working = saved && (await this.stateIfSignedIn(browser, saved));
      this.blocked = null;
      if (!working) return this.login();
      await this.replace(browser, working, (this.current?.generation ?? 0) + 1);
      await this.enqueueSave(() => this.persist(working));
      return false;
    });
  }
  // </dc sign-in-reads-saved-first>

  /** The state after opening startPath with `previous`, or null if that shows signed out. */
  private async stateIfSignedIn(browser: Browser, previous: StorageState): Promise<StorageState | null> {
    const context = await loginContext({ browser, options: this.options, previous });
    try {
      const { page, limited } = await this.openPage(context);
      const instance = new this.implementation();
      bindInstance(instance, { page, context, waitForTurn: () => this.waitForTurn() });
      const check = async () => {
        const response = await page.goto(this.options.startPath ?? "/");
        if (await (instance as unknown as ApiInternals).isLoggedOut(page)) return null;
        // An error page isn't the login page either.
        if (response && !response.ok()) throw new LempuyangError(`The site answered ${response.status()}.`);
        return captureState(context, this.options);
      };
      return await Promise.race([limited, check()]);
    } finally {
      await context.close().catch(() => {});
    }
  }

  async openPage(context: BrowserContext): Promise<OpenedPage> {
    guardContext(context, this.pacer);
    // Awaited, so that nobody can navigate before the guard is in place.
    return guardPage(await context.newPage(), this.pacer);
  }

  waitForTurn(): Promise<void> {
    return this.pacer.turn();
  }

  /** Fails or waits while the site has asked for fewer requests. */
  ready(): Promise<void> {
    return this.pacer.ready();
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      await Promise.allSettled([...this.running]);
      this.closed = true;
      await this.pending?.catch(() => {});
      await this.saving;
      await this.browser?.close();
    })();
    return this.closing;
  }

  private usable(): Working | null {
    const current = this.current;
    return current && !current.expired && current.browser.isConnected() ? current : null;
  }

  // Everyone who needs a login shares one attempt. No await may come between checking and setting `pending`.
  private async ensure(): Promise<boolean> {
    if (this.usable()) return false;
    if (this.pending) return this.pending;
    if (this.blocked) throw again(this.blocked);
    return this.share(() => this.start());
  }

  private share(work: () => Promise<boolean>): Promise<boolean> {
    this.pending = work().finally(() => (this.pending = null));
    return this.pending;
  }

  /** The key is read before anything else, so that a keyring failure costs no login. */
  private async prepare(): Promise<Browser> {
    const key = await this.account.getOrCreateKey();
    if (this.current && this.key && !key.equals(this.key)) {
      this.current.stale = true;
      this.current.expired = true;
    }
    this.key = key;
    if (!this.browser?.isConnected()) {
      this.browser = await chromium.launch({ channel: "chromium", headless: true, ...this.options.launch });
    }
    return this.browser;
  }

  /** Resolves to true if it logged in. */
  private async start(): Promise<boolean> {
    const browser = await this.prepare();
    const current = this.current;
    if (current && !current.expired) {
      await this.replace(browser, current.state, current.generation);
      return false;
    }
    if (!current) {
      const loaded = await this.account.loadSession();
      if (loaded) {
        await this.replace(browser, loaded, 1);
        return false;
      }
    }
    return this.login();
  }

  private async login({ headed, timeoutMs }: AuthenticateOptions = {}): Promise<boolean> {
    // <dc manual-sign-in/>
    const { manualSignIn } = this.options;
    if (manualSignIn !== undefined && !headed) throw new ManualSignInError(manualSignIn);
    const browser = this.browser!;
    const credentials = await this.account.getCredentials().catch((error: unknown) => {
      // The person can type them into the window.
      if (headed && error instanceof CredentialsMissingError) return null;
      throw error;
    });
    const current = this.current;
    const previous = current ? (current.stale ? null : current.state) : await this.account.loadSession();
    let state: StorageState;
    try {
      const input = {
        browser,
        implementation: this.implementation,
        options: this.options,
        accountId: this.account.folder,
        prompts: this.options.prompts,
        humanTimeoutMs: timeoutMs,
        previous,
        openPage: (context: BrowserContext) => this.openPage(context),
        waitForTurn: () => this.waitForTurn(),
      };
      state = headed
        ? await this.visibly({ ...input, credentials }, timeoutMs)
        : await performLogin({ ...input, credentials: credentials! });
    } catch (error) {
      const rejected = error instanceof LoginFailedError && error.reason === "rejected";
      if (rejected || error instanceof HumanActionRequiredError) this.blocked = error;
      throw error;
    }
    await this.replace(browser, state, (this.current?.generation ?? 0) + 1);
    await this.enqueueSave(() => this.persist(state));
    return true;
  }

  /** Logs in with a second, visible browser, which is closed afterwards. */
  private async visibly(
    input: Omit<LoginInput, "credentials"> & { credentials: StoredCredentials | null },
    timeoutMs: number | undefined,
  ): Promise<StorageState> {
    const browser = await chromium.launch({ channel: "chromium", ...this.options.launch, headless: false });
    try {
      return await performVisibleLogin({ ...input, browser, ...(timeoutMs !== undefined && { timeoutMs }) });
    } finally {
      await browser.close().catch(() => {});
    }
  }

  private async replace(browser: Browser, state: StorageState, generation: number): Promise<void> {
    const context = await browser.newContext({
      ...this.options.context,
      baseURL: this.options.baseURL,
      storageState: state,
    });
    const old = this.current;
    this.current = { browser, context, generation, state, key: this.key!, leases: 0, expired: false };
    if (old) await this.closeIfUnused(old);
  }

  private async closeIfUnused(working: Working): Promise<void> {
    if (working !== this.current && working.leases === 0) await working.context.close().catch(() => {});
  }

  private reduce(state: StorageState): StorageState {
    return keepSiteState(state, [new URL(this.options.baseURL).hostname, ...(this.options.sessionHosts ?? [])]);
  }
}

/** A new error of the same kind, for a call that is refused because of an earlier one. */
const again = (error: LoginFailedError | HumanActionRequiredError) =>
  error instanceof HumanActionRequiredError
    ? new HumanActionRequiredError(error.need, error.message)
    : new LoginFailedError("rejected", error.message);

const closedError = () => new LempuyangError("This API has been closed.");

function warnNotSaved(error: unknown): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  process.emitWarning(`lempuyang couldn't save the session${code ? ` (${code})` : ""}.`);
}
