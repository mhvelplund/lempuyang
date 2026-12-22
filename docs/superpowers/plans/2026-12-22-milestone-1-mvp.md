# Milestone 1 (MVP) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. The implementer is a Sonnet agent. Steps use checkbox (`- [ ]`) syntax for tracking. Also use the `directors-commentary` skill whenever a step says "dc".

**Goal:** An author writes one class for a site with a login form; callers use it as a typed object with automatic, headless, encrypted login and re-login.

**Architecture:** `createApi()` returns a proxy that runs every public method on a fresh instance and page. A `SessionManager` owns the browser, the numbered working contexts and the single shared login attempt. A `Pacer`, fed by CDP `Fetch` on each page, spaces page loads and enforces back-off. The keyring and data folder sit behind internal interfaces that tests replace.

**Tech Stack:** Node 26.15.1, TypeScript 7.1.2, Playwright 1.66.1, `@napi-rs/keyring` 2.1.3, Vitest 5.1.2 (Vite 8.4.5), mise, `dc` 1.5.0.

**Spec:** `docs/milestones/01-mvp.md` and `docs/design.md`. Read both. `docs/milestones/README.md` has the finishing rules.

## Working rules for the implementer

- Do the tasks in order. Don't start one while the previous task's tests or lint fail.
- Where the plan gives a name, value, order or pseudocode, use it exactly. Where it is silent, choose the simplest option and continue.
- **Stop and report `needs input`** if a "Stop" row in Task 1 fails, if a test can pass only by weakening its assertion, or if the plan contradicts the design. Don't work around it.
- Never fix a flaky test with a longer sleep or a retry. Find the race. Wait for conditions, not for time.
- Never skip or delete a test to make a step pass. Report the output instead.
- Don't add features, options or dependencies that aren't listed.

## Context

The repository holds only documents. This milestone proves the core claim: a session expires and nobody has to do anything. Everything later builds on these interfaces.

Research while planning already settled or sharpened some of the listed risks:

| Risk | Found | Consequence |
|---|---|---|
| Decorators in Vitest | Vite 8 transforms with Oxc, whose docs cover only *legacy* decorators | Use the spec's fallback: compile with `tsc`, run Vitest on the output |
| Browser build | Playwright docs confirm `channel: "chromium"` and `install --no-shell` | Use both |
| `route()` and cache | Playwright docs: "Enabling routing disables http cache" | Use CDP `Fetch`; popups are still unproven |
| Keyring | `AsyncEntry` and `findCredentialsAsync(service)` exist. The latter returns passwords too | `list()` must drop them. Matching and size limit are unproven |
| Saved state | Playwright can now also save OPFS and passkeys; both are off by default | Request only `indexedDB: true`, and build the saved object from an allowlist |

## Global Constraints

- Windows 11 only. Other systems get a clear `LempuyangError` from `src/platform/`.
- ESM package **`@mhvelplund/lempuyang`**, `"private": true`, MIT. Only the npm package is scoped. The command, the keyring service and the data folder stay `lempuyang`.
- All versions exact, except the peer range `playwright: ^1.66.1`.
- Standard decorators. Never set `experimentalDecorators`.
- Leave milestone 2 members out of the types: `LoginForm.totp`, `.sentCode`, `.approval`, `.challenge`, `Credentials.totp`, `ApiBase.human`, `CreateApiOptions.prompts`, and options of `authenticate()`.
- Never use Playwright's `storageState({ path })`. Never write Playwright data unencrypted. No plaintext fallback.
- No secret in a log, error, CLI argument or assertion message. In tests, assert on booleans (`expect(text.includes(secret)).toBe(false)`), so that a failure doesn't print the secret.
- Never change `navigator.webdriver`, the user agent or similar.
- Tests use only the demo site, on an ephemeral port, with an in-memory `SecretStore` and a temporary data folder. Only `keyring.test.ts` touches the real keyring, with service `lempuyang-test-<uuid>` and cleanup in `afterEach`.
- Browser tests set `minPageIntervalMs: 0` unless they test pacing.
- Comments stay to one line; reasoning goes in the root `.dc.yaml` as described in `docs/design.md`.
- Any difference from the design is written back into the design in the same commit.
- Work on a branch, never on `main`. Conventional commits.

## Review Focus

Each line has a test in the task named.

1. **The user stores a different username for an account that has a saved session.** Calls must not continue as the old user. (Task 4)
2. **The browser crashes between two calls.** The next call starts a new browser and works, without a new login. (Task 7)
3. **Saving the session fails after a successful update.** The caller gets the result. An error would invite a duplicate update. (Task 7)
4. **The site is unreachable or returns 500.** The caller sees the method's own error. It isn't treated as an expired session or a rejected password, and the saved session is kept. (Task 7)
5. **`Retry-After` is an HTTP date, in the past, or nonsense.** Dates are honored, past dates mean "now", nonsense means 60 seconds. (Task 8)

## Files

```text
mise.toml  package.json  LICENSE  README.md  vitest.config.ts
tsconfig.json            src/ -> dist/ (published code and CLI)
tsconfig.test.json       src/, test/, examples/ -> build/ (tests and demo)
src/index.ts             public exports only
src/errors.ts            error classes
src/api-base.ts          ApiBase, Credentials, LoginForm, instance binding
src/headless-login.ts    filling in a form and judging the result
src/replay-safe.ts       decorator and lookup
src/create-api.ts        options, ApiMethods, ApiSession, proxy
src/call.ts              what happens on one call
src/session.ts           browser, generations, shared login, saving
src/login.ts             one login attempt
src/site-state.ts        dropping other sites' data
src/redact.ts            removing credential values from text
src/pacing/pacer.ts      timing, no Playwright
src/pacing/page-guard.ts connects a page to the pacer
src/store/account.ts     keyring names, credentials, key, session file
src/store/sealed-file.ts encryption and atomic writing
src/platform/index.ts    SecretStore, Platform, choice by OS
src/platform/windows.ts  keyring and %LOCALAPPDATA%
src/cli/main.ts          argument parsing, exit code
src/cli/credentials.ts   set, list, delete
src/cli/prompt.ts        visible and hidden prompts
examples/demo-site/      server.ts, main.ts, invoice-api.ts, demo.ts
test/                    one *.test.ts per area, helpers.ts
```

---

### Task 1: Tooling and risk checks

**Files:** Create `mise.toml`, `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.test.json`, `vitest.config.ts`, `LICENSE`, `src/index.ts`, `test/toolchain.test.ts`, `docs/superpowers/plans/2026-12-22-milestone-1-mvp.md`. Modify `.gitignore`, `docs/design.md`.

**Produces:** the mise tasks below, and settled answers to every risk. Later tasks depend on both.

- [x] **Step 1:** Copy this plan to `docs/superpowers/plans/2026-12-22-milestone-1-mvp.md`.
- [x] **Step 2: Create `mise.toml`** with the `[tools]` block from the design, verbatim, plus these tasks:

| Task | Runs |
|---|---|
| `setup` | `npm ci`, then `npx playwright install --no-shell chromium` |
| `build` | delete `dist` and `build`, `tsc -p tsconfig.json`, `tsc -p tsconfig.test.json` |
| `test` | depends on `build`; `npx vitest run` |
| `lint` | `tsc --noEmit -p tsconfig.test.json`, then `dc lint` on each of `src`, `test`, `examples` |
| `demo-site` | `node build/examples/demo-site/main.js` |
| `demo` | `node build/examples/demo-site/demo.js` |

  The demo tasks don't build, because `build` would delete files under a running site.
- [x] **Step 3: Create the package files.**
  - `package.json`: `name: "@mhvelplund/lempuyang"`, `version: "0.0.0"`, `type: module`, `bin.lempuyang: ./dist/cli/main.js`, `exports["."]` with `types` and `default` in `dist/`, `files: ["dist"]`, `engines.node: ">=26"`. Dependency: `@napi-rs/keyring`. Peer: `playwright`. Dev: `playwright`, `typescript`, `vitest`, `vite`, `@types/node` 26.6.12.
  - `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `target: ES2024`, `lib: [ES2024, ESNext.Disposable, ESNext.Decorators, DOM]`, `types: [node]`, `module: NodeNext`, `declaration`, `sourceMap`, `skipLibCheck`, `rootDir: src`, `outDir: dist`. `tsconfig.test.json` extends it with `rootDir: .` and `outDir: build`.
  - `vitest.config.ts`: `include: ["build/test/**/*.test.js"]`, `testTimeout: 30_000`.
  - `.gitignore`: add `node_modules/`, `dist/`, `build/`.
- [x] **Step 4: Write `test/toolchain.test.ts`**: a class with a standard method decorator that records the method in a `WeakSet`; assert that it was recorded and that the method still runs. Also an `await using` block; assert that it disposes.
- [x] **Step 5:** Run `mise install`, `npm install`, `mise run setup`, `mise run test`, `mise run lint`. Expected: one test file passes, and `dc lint` exits 0. Both `dc` programs must resolve with `mise which dc` and `mise which dc-typescript`. If `mise install` asks about trust, note it for the README.
- [x] **Step 6: Probe the remaining risks** with throwaway scripts in `.ignore/probes/` (never committed), using small local servers:

| Probe | Must hold | If not |
|---|---|---|
| Keyring round trip | Set, get, list and delete work. `findCredentials("lempuyang")` doesn't return entries of service `lempuyang-test-x` | Filter by an exact marker in the entry name |
| Keyring size | Record the longest string that `setPassword` accepts (expected 1,280 characters if stored as UTF-16) | Use the measured number in Task 4 |
| Session cookie | A cookie with `expires: -1` survives `storageState()` and a new context | Stop: the design's storage choice is wrong |
| `storageState()` traffic | Calling it sends no request to the site, and raises no `page` event on the context | Exclude its pages from the guard |
| CDP `Fetch` and cache | With `Fetch.enable({patterns:[{resourceType:"Document",requestStage:"Request"}]})`, a cacheable file is requested once in two page loads | Stop and redesign pacing |
| CDP `Fetch` coverage | It pauses main-frame `goto`, link clicks, form posts and cross-origin navigation. Redirect hops carry `redirectedRequestId`. Iframes have another `frameId` | Adjust the rule in Task 8 |
| New pages | Attaching in the `page` event catches the first load of a popup, and of `context.newPage()` followed at once by `goto()` | See below |
| Temporary files | List what Chromium writes under `%TEMP%` during a run, and what is left after `close()` | Correct "Known limits" |
| Error text | `fill("s3cret", {timeout: 200})` on a missing field gives an error containing `s3cret` | Find another failure that leaks, for the Task 6 test |

  If a new page's first load can't be caught, accept that it isn't delayed, but report it to the pacer from the `request` event so that the *next* load is spaced after it. Write this limit into the design.
- [x] **Step 7:** Add a short "Checked in milestone 1" section to `docs/design.md` with each answer, and correct any statement that proved false. Remove "This file is a starting point and hasn't been run yet." If a "Stop" row fails, end here and report `needs input`.
- [x] **Step 8:** Write the scoped name into the documents. Leave the `lempuyang` command, keyring service and folder names alone.
  - `docs/design.md`, "Project layout": the package is `@mhvelplund/lempuyang` with a `lempuyang` command, and the reference project uses `"@mhvelplund/lempuyang": "file:../lempuyang"`.
  - `docs/milestones/03-mcp-adapter.md`: the entry point is `@mhvelplund/lempuyang/mcp`.
  - `docs/milestones/04-reference-implementation.md`: the dependency in task 2, and the two import names in the acceptance tests.
- [x] **Step 9:** Commit `chore: add toolchain and record risk checks`.

---

### Task 2: Demo site

**Files:** Create `examples/demo-site/server.ts`, `examples/demo-site/main.ts`, `test/demo-site.test.ts`.

**Produces:**

```ts
interface PageLoad { method: string; path: string; at: number }          // at: Date.now()
interface DemoStats { logins: number; failedLogins: number; updates: number; assetLoads: number; pageLoads: PageLoad[] }
interface DemoSite { url: string; port: number; close(): Promise<void> }
function startDemoSite(options?: { port?: number }): Promise<DemoSite>   // default port 0
```

- [x] **Step 1: Write failing tests** using `fetch` with `redirect: "manual"`:
  - signed-out `GET /invoices` gives 302 to `/login`;
  - `POST /login` with `demo` / `correct-horse` redirects to `/invoices`; its `Set-Cookie` has `HttpOnly` and neither `Expires` nor `Max-Age`; `logins` is 1;
  - a wrong password gives the form with an element `role="alert"`, and `failedLogins` is 1;
  - `/invoices` lists exactly `INV-001`, `INV-002`, `INV-003`;
  - `POST /invoices/INV-002` changes the amount and adds 1 to `updates`;
  - `expire-sessions` makes the old cookie redirect to `/login`;
  - `expire-during-next-update` adds 1 to `updates`, redirects to `/login`, and affects one update only;
  - `limit-requests?retryAfter=5` gives one 429 with that header; without the parameter there is no header; `status=503` changes the status;
  - `reset` restores the data, sets all counts to zero **and ends all sessions**.
- [x] **Step 2:** Run `mise run test`. Expected: FAIL, module not found.
- [x] **Step 3: Implement** with `node:http` and in-memory data, listening on `127.0.0.1`. Besides the routes in the milestone:
  - labels are `Username` and `Password`, the login button is `Sign in`, the edit form has `Amount` and a `Save` button; a successful update redirects to `/invoices`;
  - invoices have `id`, `customer`, `amount` (a number); escape all values in HTML;
  - `GET /style.css`, linked from every page, with `Cache-Control: max-age=3600`, counted in `assetLoads`;
  - `GET /__test/foreign`, which sets a cookie `foreign=1` and `localStorage.foreign = "1"`. Tests open it through `localhost`;
  - `GET /__test/break-next?status=500`, answering the next page load with that status;
  - `pageLoads` records everything except `/style.css` and `/__test/*`.

  `main.ts` starts it on port 4717 and prints the URL.
- [x] **Step 4:** Run `mise run test`. Expected: PASS.
- [x] **Step 5:** Commit `feat: add demo site`.

---

### Task 3: Errors, secret store and encrypted files

**Files:** Create `src/errors.ts`, `src/platform/index.ts`, `src/platform/windows.ts`, `src/store/sealed-file.ts`, `src/store/account.ts`, `test/helpers.ts`, `test/keyring.test.ts`, `test/sealed-file.test.ts`, `test/account.test.ts`.

**Produces:**

```ts
class LempuyangError extends Error {}
class CredentialsMissingError extends LempuyangError { constructor(site: string, account: string) }
class LoginFailedError extends LempuyangError { readonly reason: "rejected" | "error"; constructor(reason, message: string) }
class SessionExpiredError extends LempuyangError { readonly mayHavePartlyCompleted: boolean; constructor(partly: boolean, options?: ErrorOptions) }
class RateLimitedError extends LempuyangError { readonly retryAt: Date; readonly mayHavePartlyCompleted: boolean; constructor(retryAt: Date, partly: boolean) }

interface Platform { secrets: SecretStore; dataRoot: string }            // SecretStore as in the milestone
function defaultPlatform(): Platform                                     // service "lempuyang"
class WindowsKeyring implements SecretStore { constructor(service: string) }

interface Binding { site: string; account: string; kind: "session" }
function seal(key: Buffer, binding: Binding, plain: Buffer): Buffer
function open(key: Buffer, binding: Binding, sealed: Buffer): Buffer | null   // null: damaged or wrong binding
function writeAtomic(file: string, data: Buffer): Promise<void>

interface StoredCredentials { username: string; password: string }
class AccountStore {
  constructor(platform: Platform, site: string, account: string)
  readonly folder: string
  getCredentials(): Promise<StoredCredentials>        // throws CredentialsMissingError
  setCredentials(c: StoredCredentials): Promise<void>
  getOrCreateKey(): Promise<Buffer>
  loadSession(): Promise<StorageState | null>
  saveSession(key: Buffer, state: StorageState): Promise<void>
  deleteSession(): Promise<void>
  deleteAll(): Promise<boolean>                       // true if credentials existed
}
function listAccounts(secrets: SecretStore): Promise<{ site: string; account: string }[]>

// test/helpers.ts
class MemorySecrets implements SecretStore { unavailable: boolean }      // true: every method throws
function testPlatform(): Promise<Platform & { secrets: MemorySecrets }>  // temporary dataRoot, removed after the test
```

`StorageState` is `Awaited<ReturnType<BrowserContext["storageState"]>>`, exported as a type from `src/site-state.ts`. Create that file here with only the type.

- [x] **Step 1: Write failing tests.**
  - *keyring:* set, get, list and delete on the real keyring; `get` of an absent name is `null`; `delete` returns `true`, then `false`; `list()` contains names and no secret.
  - *sealed file:* a round trip works; output starts with `LPYG`, then byte `1`; sealing twice gives different bytes; changing any one of these gives `null`: a content byte, the tag, the version, the key, `site`, `account`, `kind`; an empty or truncated file gives `null`.
  - *account:* the folder is the first 32 hex characters of SHA-256 of `JSON.stringify([site, account])`; sites `a:b` + account `c` and `a` + `b:c` use different names; `listAccounts` decodes names and ignores `key:` entries; `loadSession` is `null` for a missing file, a missing key and a file copied from another account; no `.tmp` file remains after a save; with `unavailable = true`, every method rejects and the data folder stays empty; `CredentialsMissingError` contains `lempuyang credentials set acme --account me`.
- [x] **Step 2:** Run the tests. Expected: FAIL, modules not found.
- [x] **Step 3: Implement.**
  - Names follow the design's table; the key is stored as base64. Layout, nonce and AES-256-GCM follow "Data at rest". Additional data is `JSON.stringify([1, site, account, kind])`.
  - `WindowsKeyring` uses `AsyncEntry` and `findCredentialsAsync`, and wraps failures in a `LempuyangError` saying that the keyring isn't available.
  - `getOrCreateKey()` treats a value that isn't 32 bytes as missing. `loadSession()` never creates a key. A keyring *failure* is thrown and never treated as a missing key.
  - `writeAtomic` writes `<file>.<random>.tmp` in the same folder and renames it, retrying `EPERM` and `EBUSY` up to 5 times, 50 ms apart, because Windows refuses to replace a file that is being read. It removes the temporary file on failure.
  - Errors for unreadable stored credentials must not quote their content.
- [x] **Step 4:** Add dc entry `binding` (additional data in encryption). Run `mise run test` and `mise run lint`. Expected: PASS.
- [x] **Step 5:** Commit `feat: add keyring and encrypted session files`.

---

### Task 4: Credentials commands

**Files:** Create `src/cli/main.ts`, `src/cli/credentials.ts`, `src/cli/prompt.ts`, `test/cli.test.ts`. Modify `docs/design.md`.

**Consumes:** `AccountStore`, `listAccounts`, `Platform` (Task 3).

**Produces:**

```ts
interface Terminal { ask(label: string): Promise<string>; askHidden(label: string): Promise<string>; print(line: string): void; printError(line: string): void }
function runCli(args: string[], platform: Platform, terminal: Terminal): Promise<number>   // exit code
```

- [x] **Step 1: Write failing tests** with a scripted `Terminal`:
  - `credentials set demo` asks `Username`, then hidden `Password`, stores under account `default`, returns 0, and prints no password;
  - `credentials set demo --password x` and an extra positional argument return 2 and store nothing;
  - an empty username or password returns 1 and stores nothing;
  - credentials that exceed the keyring limit measured in Task 1 return 1 with a clear message;
  - `credentials list` prints `demo  default` and no username or password;
  - `credentials delete demo` removes both keyring entries and the folder; for an unknown account it returns 1;
  - **Review Focus 1:** with a saved session, `set` with a *different* username deletes `session.bin`; with the same username it keeps it.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3: Implement** with `node:util` `parseArgs`. The hidden prompt uses `node:readline` with a muted output stream. If stdin isn't a terminal, `ask` and `askHidden` fail with a message saying that a terminal is needed. `main.ts` starts with `#!/usr/bin/env node`, uses `defaultPlatform()`, prints only `error.message`, and sets `process.exitCode`.
- [x] **Step 4:** Record the deletion on a changed username in the design, under "Credentials".
- [x] **Step 5:** Run `mise run test`. Expected: PASS. Then, by hand: `node dist/cli/main.js credentials set plan-check`, `list`, `delete plan-check`; the password must not echo.
- [x] **Step 6:** Commit `feat: add credentials commands`.

---

### Task 5: ApiBase, `@replaySafe` and the wrapper

**Files:** Create `src/api-base.ts`, `src/replay-safe.ts`, `src/create-api.ts`, `test/wrapper.test.ts`, `test/types.test.ts`. Modify `src/index.ts`.

**Produces:** everything in the design's "Public interface" except milestone 2 members, and internally:

```ts
interface InstanceBinding { page: Page; context: BrowserContext; waitForTurn(): Promise<void> }
function bindInstance(instance: ApiBase, binding: InstanceBinding): void          // module-level WeakMap
function isReplaySafe(method: Function): boolean                                 // module-level WeakSet
type ApiMethods<T> = { [K in keyof T]: T[K] extends (...args: any[]) => Promise<any> ? T[K] : never };

interface CallRunner { run(name: string, args: unknown[]): Promise<unknown>; authenticate(): Promise<void>; close(): Promise<void> }
function wrap<T extends ApiBase>(implementation: new () => T, runner: CallRunner): ApiMethods<T> & ApiSession
function createApiWith<T extends ApiBase>(implementation: new () => T, options: CreateApiOptions, platform: Platform): Promise<ApiMethods<T> & ApiSession>
```

`createApi` calls `createApiWith(..., defaultPlatform())`. Only `createApi`, `replaySafe`, `ApiBase`, the errors and the public types are exported from `index.ts`. The session behind `createApiWith` arrives in Task 7; here, `wrap` is tested with a fake runner.

- [x] **Step 1: Write failing tests.**
  - A method on the class, and one inherited from an intermediate class, both reach `runner.run` with their name and arguments.
  - `await` on an async function that returns the wrapper gives the wrapper; `then`, `login`, `isLoggedOut`, `headlessLogin`, `constructor`, class fields and unknown names are `undefined`.
  - Defining `authenticate` or `close` throws an error that names the method.
  - `new Impl()` followed by reading `this.page` or `this.context` throws an error containing `createApi()`.
  - `isReplaySafe` is true for a marked method, also through a subclass, and false for an unmarked override.
  - `await using` calls `close()`.
  - *Types,* checked by the build with `// @ts-expect-error`: calling a public method that returns a plain `string`; assigning such a wrapper to an interface that needs it; accessing `login` on the wrapper; `authenticate({ headed: true })`. One positive case: the wrapper of a small class defined in the test, which implements a local interface, is assignable to that interface.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3: Implement.** Collect names once, walking prototypes from the implementation up to but not including `ApiBase.prototype`. Skip `constructor`, accessors, non-functions, and every name that exists on `ApiBase.prototype`, plus the abstract `login` and `isLoggedOut`. The proxy target is an empty frozen object with a null prototype. `createApiWith` rejects an empty `site` or `account`, and an invalid `baseURL` or `sessionHosts` entry, before anything starts. `headlessLogin` throws "not implemented" until Task 6.
- [x] **Step 4:** Add dc entry `no-then`. Run `mise run test` and `mise run lint`. Expected: PASS.
- [x] **Step 5:** Commit `feat: add ApiBase and the call wrapper`.

---

### Task 6: One login attempt

**Files:** Create `src/headless-login.ts`, `src/login.ts`, `src/redact.ts`, `examples/demo-site/invoice-api.ts`, `test/site-state.test.ts`, `test/login.test.ts`. Modify `src/site-state.ts`, `src/api-base.ts`.

**Consumes:** `bindInstance`, `LoginForm`, `AccountStore`, errors, `startDemoSite`.

**Produces:**

```ts
function keepSiteState(state: StorageState, hosts: string[]): StorageState
function redact(text: string, secrets: string[]): string
function headlessLogin(page: Page, credentials: Credentials, form: LoginForm, isLoggedOut: () => Promise<boolean>): Promise<void>

interface OpenedPage { page: Page; limited: Promise<never> }   // Until Task 8, `limited` never settles

interface LoginInput {
  browser: Browser; implementation: new () => ApiBase; options: CreateApiOptions;
  credentials: Credentials; previous: StorageState | null;
  openPage(context: BrowserContext): Promise<OpenedPage>;
  waitForTurn(): Promise<void>;
}
function performLogin(input: LoginInput): Promise<StorageState>          // already reduced to the site
```

`InvoiceApiImpl` implements `getInvoices()` (`@replaySafe`) and `updateInvoice(invoice)`, with `rejected: page.getByRole("alert")`. `updateInvoice` clicks `Save`, then waits for the URL to leave `/invoices/:id`. It imports from `../../src/index.js`, so that tests and the demo share one `ApiBase`.

- [x] **Step 1: Write failing tests.**
  - *`keepSiteState` for host `app.acme.example`:* keeps cookie domains `app.acme.example`, `.app.acme.example` and `.acme.example`; drops `acme.example` (host-only), `.other.example`, `.cme.example` and `xapp.acme.example`; keeps an origin on any port of that host, and drops others; the result has only the keys `cookies` and `origins`, even if the input also has `credentials`; for host `127.0.0.1`, drops `localhost`.
  - *`redact`:* removes plain, JSON-escaped and `encodeURIComponent` forms, longest first; an empty secret changes nothing.
  - *`performLogin`:* success gives a state with the demo cookie, and one login; a wrong password gives `reason: "rejected"` with one failed login, well before `timeoutMs`; without `rejected`, it still gives `"rejected"` after `timeoutMs`; a missing username field gives `"error"`; the leaking `fill()` from Task 1 gives `"error"` whose message, stack and `cause` hold neither credential; a username on a first screen with `next` works (use `page.setContent`); a `previous` state that is still signed in works and submits no form.
  - *Other hosts:* a login that also visits `http://localhost:<port>/__test/foreign` saves neither cookie nor local storage of `localhost`; with `sessionHosts: ["localhost"]` it saves both.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3: Implement `headlessLogin`** in this order:

```text
goto(form.url); if not isLoggedOut(): return                  // already signed in
fill username; if next: click next; fill password; click submit
until timeoutMs (15000), every 100 ms:
  if rejected is visible        -> throw LoginFailedError("rejected")
  if isLoggedOut() is false     -> return                     // ignore its errors here: the page may be navigating
throw LoginFailedError("rejected")                            // can't tell slow from refused
```

  After `submit` has been clicked, every failure is `"rejected"`, because the password may have been sent. Task 8 adds the exception for `RateLimitedError`.
- [x] **Step 4: Implement `performLogin`:** new context from `options.context`, `baseURL` and `previous`; bind a new instance to a new page; call `login()`; open `startPath`; if still signed out, throw `"rejected"`; capture `storageState({ indexedDB: true })`; reduce it; close the context in `finally`. Any error that isn't a `RateLimitedError` becomes a new `LoginFailedError` with a redacted message, keeping `reason` if it was already a `LoginFailedError`. Build cookies and origins from an allowlist of known properties.
- [x] **Step 5:** Add dc entries `separate-login-context`, `redact-login-errors`, `drop-other-sites`, `no-state-path`. Run `mise run test` and `mise run lint`. Expected: PASS.
- [x] **Step 6:** Commit `feat: add headless login`.

---

### Task 7: Sessions and the full call sequence

**Files:** Create `src/session.ts`, `src/call.ts`, `test/calls.test.ts`, `test/data-protection.test.ts`. Modify `src/create-api.ts`.

**Consumes:** `performLogin`, `AccountStore`, `wrap`, `CallRunner`, `isReplaySafe`, `bindInstance`.

**Produces:**

```ts
interface Lease { context: BrowserContext; generation: number; freshLogin: boolean; release(): Promise<void> }
class SessionManager {
  constructor(implementation: new () => ApiBase, options: CreateApiOptions, account: AccountStore)
  acquire(): Promise<Lease>
  loginAfter(generation: number): Promise<void>     // no-op if a newer generation exists
  markExpired(generation: number): void
  save(lease: Lease): Promise<void>                 // never rejects
  authenticate(): Promise<void>
  openPage(context: BrowserContext): Promise<OpenedPage>      // Until Task 8: context.newPage(), and a `limited` that never settles
  close(): Promise<void>
}
function runCall(session: SessionManager, implementation: new () => ApiBase, options: CreateApiOptions, name: string, args: unknown[]): Promise<unknown>
```

- [x] **Step 1: Write failing tests** for every item under "Login and expiry" in the milestone, one test each, checking counts through `/__test/stats`. Also:
  - two parallel calls see different pages, and an internal `this.x()` call sees the same page;
  - after a rejected login, `authenticate()` makes exactly one new attempt; with corrected credentials, later calls then work;
  - missing credentials give `CredentialsMissingError`, and no page load reaches the site;
  - `close()` waits for a running call, rejects later calls with `LempuyangError`, and can be called twice;
  - `close()` without any call never starts a browser;
  - a session that ends again after the repeat gives `SessionExpiredError` with `mayHavePartlyCompleted: false`;
  - **Review Focus 2:** close the browser from inside a test method (`this.context.browser()!.close()`); the next call works and `logins` stays 1;
  - **Review Focus 3:** replace `session.bin` with a folder of that name before `updateInvoice` finishes; the call resolves and `updates` is 1;
  - **Review Focus 4:** with `break-next?status=500`, a method that checks the response rejects with its own error, `logins` is unchanged and `session.bin` still exists. With the site stopped, a first login gives `reason: "error"`.
- [x] **Step 2: Write failing data protection tests:** after a full run, no file under `dataRoot` contains the username, password or cookie value, as UTF-8, UTF-16LE or base64; an altered file, a missing key and a file copied from another account each cause one fresh login; an unavailable keyring rejects the call, with no login and an empty data folder.
- [x] **Step 3:** Run. Expected: FAIL.
- [x] **Step 4: Implement `SessionManager`.**
  - Launch lazily with `{ channel: "chromium", headless: true, ...options.launch }`. If the browser has disconnected, start another and recreate the context from the last state in memory.
  - Read the key before logging in, so that a keyring failure costs no login. Keep the key in memory for later saves.
  - One shared promise covers "load or log in". All callers await it. `acquire()` returns `freshLogin: true` to those that waited for a login.
  - A rejected login is remembered, and every later call throws the same kind of error until `authenticate()`. `authenticate()` clears it and always runs a login attempt, which `headlessLogin` ends early if the site is still signed in.
  - Coordinate with this state and logic. There must be no `await` between checking `pending` and setting it:

```text
state: current { context, generation, state, leases, expired } | null
       pending: Promise<boolean> | null      rejected: LoginFailedError | null

acquire():
  if closed: throw LempuyangError
  waited = false
  while no usable current (null, expired, or browser disconnected):
    waited = await ensure() or waited    // ensure() resolves to true if it ran or joined a login
  current.leases += 1                    // no await since the loop's last check
  return lease(current, freshLogin: waited)

loginAfter(generation):
  if current exists and current.generation == generation: current.expired = true
  await ensure()                         // returns at once if current is newer and usable

ensure():
  if current is usable: return false
  if pending: return await pending
  if rejected: throw a new LoginFailedError("rejected") with the same message
  pending = start().finally(() => pending = null)
  return await pending

start():
  key = getOrCreateKey(); if there is no connected browser: launch one
  if current isn't null or expired, but its browser is gone: recreate its context from current.state; return false
  if nothing loaded yet and loadSession() gives a state: current = context from it, generation 1; return false
  state = performLogin(previous: last known state)   // on "rejected": remember it, then rethrow
  current = new context from state, generation + 1; save; close the old context if it has no leases
  return true

authenticate():
  wait for pending, ignoring its result; rejected = null
  pending = the login part of start(), even if current is usable; await it
```

  - Each login adds 1 to the generation. An old context closes when its last lease is released.
  - `save()` runs one at a time, skips old generations (checked before and after capturing), reduces the state, and reports failure with `process.emitWarning` and no detail beyond the error code.
- [x] **Step 5: Implement `runCall`:**

```text
safe = isReplaySafe(implementation.prototype[name])
for attempt in [1, 2]:
  lease = session.acquire(); { page } = session.openPage(lease.context); instance = new, bound to page
  if not safe and not lease.freshLogin:
    goto startPath
    if isLoggedOut: release; loginAfter(lease.generation); restart with a new lease that skips this check
  outcome = settle(instance[name](...args))
  signedOut = isLoggedOut(page)         // if this throws: the method's error wins, otherwise throw this one
  if not signedOut:
    save(lease); close page; release; return or throw outcome
  close page; release
  if not safe:
    markExpired(lease.generation)
    throw SessionExpiredError(true, { cause: the method's error, if any })
  if attempt == 2: throw SessionExpiredError(false)
  loginAfter(lease.generation)
```

  The page is closed and the lease released on every path, including errors.
- [x] **Step 6:** Connect `createApiWith` to `SessionManager` and `runCall`. Add dc entries `check-before-unsafe`, `check-after-success`, `generations`, `save-never-fails-a-call`. Write the last one, and the exact meaning of `authenticate()`, into the design.
- [x] **Step 7:** Run `mise run test` three times, to expose timing faults, then `mise run lint`. Expected: PASS each time.
- [x] **Step 8:** Commit `feat: add automatic login and re-login`.

---

### Task 8: Pacing and backing off

**Files:** Create `src/pacing/pacer.ts`, `src/pacing/page-guard.ts`, `test/pacer.test.ts`, `test/pacing.test.ts`. Modify `src/session.ts`, `src/call.ts`, `src/login.ts`, `src/headless-login.ts`.

**Produces:**

```ts
class Pacer {
  constructor(intervalMs: number)
  turn(): Promise<void>                    // waits for back-off (30 s or less) and spacing; throws RateLimitedError(retryAt, false)
  ready(): Promise<void>                   // back-off only; does not use up a turn
  limit(retryAt: Date): void               // keeps the later of two times
}
function retryAtFrom(header: string | undefined, now: number): Date
function guardPage(page: Page, pacer: Pacer): Promise<OpenedPage>   // `limited` rejects when this page is rate limited
```

- [x] **Step 1: Write failing unit tests** with fake timers: five `turn()` calls start at 0, 1000, 2000, 3000 and 4000 ms; with interval 0 none waits; `turn()` waits when 30 s remain and throws at once when 31 s remain. **Review Focus 5:** `retryAtFrom` with `"5"`, an HTTP date, a past date (gives `now`), `"soon"` and `undefined` (both give `now` + 60 s).
- [x] **Step 2: Write failing browser tests** for every item under "Pacing" in the milestone, reading `pageLoads` and `assetLoads`. For server-side gaps, accept 950 ms or more. Also:
  - 503 with `Retry-After` limits; 503 without it doesn't;
  - a 429 on the page load of a running update gives `mayHavePartlyCompleted: true`; on the check before it, `false`;
  - after `limit-requests?retryAfter=2`, the next call waits and succeeds; after `retryAfter=120`, it fails at once and `pageLoads` doesn't grow;
  - after a 429 during login, a later call logs in normally;
  - a method that swallows the failed page load still ends with `RateLimitedError`;
  - an iframe and a redirect use no extra turn;
  - `waitForTurn()` followed by `context.request` is spaced after the previous page load;
  - a popup's load behaves as recorded in Task 1.
- [x] **Step 3:** Run. Expected: FAIL.
- [x] **Step 4: Implement `guardPage`** with `context.newCDPSession(page)` and the `Fetch.enable` pattern from Task 1. On `Fetch.requestPaused`: continue at once if it isn't the main frame or has `redirectedRequestId`; otherwise `await pacer.turn()`, then continue. If `turn()` throws, call `Fetch.failRequest` with `BlockedByClient` and reject `limited`. A `response` listener handles main-frame navigation responses with 429, or 503 with `Retry-After`: call `pacer.limit()`, then reject `limited`. Ignore CDP errors after the page has closed, and add a no-op `catch` to `limited`.
- [x] **Step 5: Connect it.**
  - `openPage` returns `await guardPage(await context.newPage(), pacer)`, so nobody can navigate before the guard is in place.
  - `runCall` starts with `pacer.ready()`, before the browser starts. It races the check, the method and `isLoggedOut` against `limited`, then closes the page. `mayHavePartlyCompleted` is true only once an unsafe method has started. It never repeats the call.
  - `performLogin` races in the same way, and passes `RateLimitedError` through without counting it as rejected.
  - Attach guards to other pages from the context's `page` event. A limit on a popup goes to the call that owns its `opener()`. For a page the author opened, it only sets the pacer.
  - Set `context.setDefaultNavigationTimeout(60_000)`, because waiting for a turn counts toward Playwright's limit. Record in the design that a very long queue can still time out.
- [x] **Step 6:** Add dc entries `pace-with-cdp-fetch` and `navigation-timeout`. Run `mise run test` three times and `mise run lint`. Expected: PASS.
- [x] **Step 7:** Commit `feat: pace page loads and back off`.

---

### Task 9: Demo, README and final check

**Files:** Create `examples/demo-site/demo.ts`, `README.md`, `test/demo.test.ts`. Modify `docs/design.md`.

**Produces:** `runDemo(options: { baseURL: string; platform: Platform; print(line: string): void }): Promise<void>`. When run directly, `demo.ts` uses port 4717 and `defaultPlatform()`, with site `demo`.

- [x] **Step 1: Write the failing test:** `runDemo` against a fresh site prints exactly the six lines in the milestone, and prints the same six lines when run a second time against the same site and data folder.
- [x] **Step 2:** Run. Expected: FAIL.
- [x] **Step 3: Implement.** Call `/__test/reset` first; it ends old sessions, so the counts always start the same. Take counts from `/__test/stats`, never from constants. If the site isn't running or credentials are missing, print one line saying which command to run, and exit with 1.
- [x] **Step 4: Write `README.md`:** what it is and its limits (personal use, no evasion, check each site's terms); setup, including `mise trust` if Task 1 needed it; the demo; writing an API, based on `InvoiceApiImpl`; the author rules from the design, with one added: *an update method must wait for the site's answer before it returns, or a login page that arrives later goes unnoticed*; pacing; where data is stored; errors.
- [x] **Step 5: Verify from a clean clone** in a temporary folder, following only the README: the six lines must match. The hidden prompt needs a person, so ask the user to enter the demo credentials if no terminal is available.
- [x] **Step 6:** Go through every acceptance test in the milestone and name the test that covers it. Confirm that each decision listed at the end of the design's "Director's commentary" has an entry, with `dc show`. Change the design's status line to say that milestone 1 is built.
- [x] **Step 7:** Run `mise run build`, `mise run test`, `mise run lint`. Expected: all exit 0. Run `git status` and `git grep` to confirm that nothing from `.ignore/` is tracked or named.
- [x] **Step 8:** Commit `feat: add demo and README`, push the branch if there is a remote, and open a draft PR.

---

## Verification

1. `mise run build`, `mise run test` and `mise run lint` all exit 0.
2. With `mise run demo-site` in one terminal, `mise run demo` in another prints the milestone's six lines, twice in a row.
3. `node dist/cli/main.js credentials list` shows `demo  default` and no secret. `credentials delete demo` then leaves no folder under `%LOCALAPPDATA%\lempuyang\`, if no other account is stored.
4. `Get-ChildItem $env:LOCALAPPDATA\lempuyang -Recurse` during step 2 shows only `session.bin`, which starts with `LPYG`.

## Decisions made here that the spec doesn't state

- `authenticate()` always attempts a login, even if the session may still be valid.
- Storing a different username deletes the saved session.
- A failed save after a successful call gives a warning, not an error.
- A failure after the submit button was pressed counts as rejected, to avoid locking accounts.
- Redirects and iframes don't use a turn. A limited call ends at once instead of waiting for the method.
- The default navigation timeout is 60 seconds instead of Playwright's 30.
