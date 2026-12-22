# Milestone 2 (TOTP and Human Fallback) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Also use the `directors-commentary` skill whenever a step says "dc".

**Goal:** Two-factor logins work headlessly from a stored seed, and when a site needs a person, lempuyang asks once, in text.

**Architecture:** `src/totp.ts` parses seeds and creates codes. `LoginHuman` carries out one login attempt's requests through the program's `HumanPrompts`. `headlessLogin()` becomes a loop that reacts to whatever the site shows after the password. Visible login is a separate function that ends in the same saved state as a headless one. `SessionManager` remembers a missed request the way it already remembers a rejected password.

**Tech Stack:** As in milestone 1. No new dependencies.

**Spec:** `docs/milestones/02-totp-and-human-fallback.md` and `docs/design.md`. Read both. `docs/milestones/README.md` has the finishing rules.

## Risks, checked while planning

| Risk | Found | Consequence |
|---|---|---|
| `otplib` 13 | Version 13.6.0 accepts a given time, but brings several `@otplib` packages and by default refuses seeds under 16 bytes. Many sites issue 10-byte seeds | Write it with `node:crypto` |
| Visible session used headlessly | The same build reports `Chrome/161` when visible and `HeadlessChrome/161` when headless | Not a blocker, but a site that ties sessions to the user agent will refuse the session. Add to the design's known limits. Don't change the user agent |
| Seed, username and password in one keyring entry | Not always: an entry holds 1,280 UTF-16 units | Store the parsed seed, not the link, and keep the existing "too long" check |

## Global Constraints

- All milestone 1 constraints still hold: Windows 11 only, exact versions, standard decorators, no `storageState({ path })`, no change to `navigator.webdriver` or the user agent, one-line comments with reasoning in the root `.dc.yaml`.
- The seed never reaches `login()`, an error, a log or a file. Codes are never saved or logged.
- In tests, assert on booleans when a secret is involved (`expect(text.includes(seed)).toBe(false)`).
- One login attempt submits the password at most once and shows at most one approval.
- An ordinary call never opens a window.
- Tests use only the demo site, on an ephemeral port, with `MemorySecrets` and a temporary data folder.
- Never fix a flaky test with a longer sleep or a retry. Wait for conditions.
- Out of scope: passkeys, reading SMS or email automatically, completing a challenge without a window, answering a CAPTCHA.
- Work on a branch, never on `main`. Conventional commits.
- A single test file runs with `mise run build`, then `npx vitest run build/test/<name>.test.js`.

## Review Focus

Each line has a test in the task named.

1. **The user updates only the password of an account that has a seed.** The seed must not vanish silently. (Task 2)
2. **The seed is pasted as sites show it:** lower case, in groups of four, with padding. It is accepted. (Task 1)
3. **The user never answers a code prompt.** The call ends after the time limit, and `close()` doesn't hang. (Task 4)
4. **The stored seed is wrong, so the site refuses the code.** One attempt, then `LoginFailedError` `rejected`, with no second code sent. (Task 5)
5. **During a visible login, a page looks signed in but isn't.** The framework must not reload `startPath` every second while the person works. (Task 6)

## Files

```text
src/totp.ts                    new: seeds, codes, one code per time step
src/human.ts                   new: Human, HumanPrompts, LoginHuman
src/terminal-prompts.ts        new: terminalPrompts()
src/visible-login.ts           new: performVisibleLogin()
src/headless-login.ts          reacting to what the site shows
src/login.ts                   passes totp and human to login(), cleans errors
src/session.ts                 remembers missed requests, starts visible login
src/api-base.ts, src/create-api.ts, src/errors.ts, src/index.ts   public types
src/store/account.ts, src/cli/credentials.ts, src/cli/prompt.ts   the seed
examples/demo-site/server.ts, main.ts, invoice-api.ts             the modes
examples/demo-site/demo-login.ts                                  new: the demo
test/totp, human, terminal-prompts, two-factor, visible-login, demo-login   new test files
```

---

### Task 1: Seeds and codes

**Files:** Create `src/totp.ts`, `test/totp.test.ts`.

**Produces:**

```ts
interface TotpSeed { secret: string; digits: number; period: number; algorithm: "SHA1" | "SHA256" | "SHA512" }  // secret: Base32, upper case, no padding
function parseSeed(text: string): TotpSeed                     // throws LempuyangError
function isSeed(value: unknown): value is TotpSeed             // for data read from the keyring
function codeAt(seed: TotpSeed, step: number): string
interface Clock { now(): number; sleep(ms: number): Promise<void> }
const systemClock: Clock
function nextCode(accountId: string, seed: TotpSeed, clock?: Clock): Promise<string>
```

- [ ] **Step 1: Write failing tests:**
  - `codeAt` gives all 18 values in RFC 6238 appendix B (8 digits, period 30). The SHA-1, SHA-256 and SHA-512 seeds are the ASCII digits `1234567890` repeated to 20, 32 and 64 bytes.
  - `parseSeed("jbsw y3dp-ehpk 3pxp==")` equals `{ secret: "JBSWY3DPEHPK3PXP", digits: 6, period: 30, algorithm: "SHA1" }`.
  - `parseSeed("otpauth://totp/Demo:demo?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=sha256")` gives those values.
  - Refused, each with a message that doesn't contain the input's secret: `""`, `"123456"`, `"JBSWY3DP"` (under 10 bytes), `"JBSWY3DPEHPK3PX!"`, a link without `secret`, `otpauth://hotp/…`, `otpauth-migration://…`, `digits=5`, `period=4`, `algorithm=MD5`.
  - `nextCode` with a fake clock: at 0 s, two codes for one account come from steps 0 and 1, and the second waited until 30 s. At 28 s it waits until 30 s; at 27 s it doesn't wait. Two simultaneous requests get different steps. Two accounts don't wait for each other.
- [ ] **Step 2:** Run. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** with `node:crypto` `createHmac`.
  - Allowed: digits 6 to 8, period 5 to 300 seconds, seed of at least 10 bytes. The minimum period matters: a period under 3 seconds would wait forever.
  - Remember the last step in a module-level `Map` by `accountId`, so that two `createApi()` objects in one program share it. Reserve the step before the first `await` that follows choosing it.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Add dc entry `own-totp` (why not `otplib`, from the table above) and `one-code-per-step`. Run `mise run lint`.
- [ ] **Step 6:** Commit `feat: create TOTP codes`.

---

### Task 2: Storing the seed

**Files:** Modify `src/store/account.ts`, `src/cli/credentials.ts`, `test/account.test.ts`, `test/cli.test.ts`, `test/keyring.test.ts`.

**Consumes:** `TotpSeed`, `parseSeed`, `isSeed`.
**Produces:** `StoredCredentials.totp?: TotpSeed`. `setCredentials()` and `getCredentials()` keep it.

- [ ] **Step 1: Write failing tests:**
  - `set` asks `Username`, `hidden Password`, then `hidden TOTP seed (optional, press Enter to skip)`. Update the existing test that lists the prompts.
  - A bare seed and an `otpauth://` link are both stored parsed. An empty answer stores no `totp`.
  - With a stored seed and the same username, the third prompt is `hidden TOTP seed (Enter keeps the stored one, - removes it)`. An empty answer keeps it, and `-` removes it.
  - With a different username, the ordinary prompt is shown and the old seed is gone.
  - An invalid seed returns 1, leaves earlier credentials *and the saved session* unchanged, and the output doesn't contain what was typed.
  - The "too long" check counts the seed.
  - Credentials stored by milestone 1, without `totp`, still load. A damaged `totp` gives the existing "can't be read" error.
  - The real keyring returns an entry with a 64-byte seed unchanged.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Do all validation before `deleteSession()`.
- [ ] **Step 4:** Run `mise run test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: store an optional TOTP seed`.

---

### Task 3: Demo site modes

**Files:** Modify `examples/demo-site/server.ts`, `main.ts`, `test/demo-site.test.ts`.

**Consumes:** `codeAt`, `parseSeed`.
**Produces:**

```ts
type DemoMode = "totp" | "approval" | "sent-code" | "challenge" | "popup";
function startDemoSite(options?: { port?: number; mode?: DemoMode; seed?: string; onCode?(code: string): void }): Promise<DemoSite>;
const DEMO_SEED = "JBSWY3DPEHPK3PXP";     // the default for `seed`, which also takes an otpauth:// link
// DemoStats gains approvalRequests: number
```

A correct password sets a random `pending` cookie and redirects as below, instead of signing in. The second step creates the session, counts the login and redirects to `/invoices`. Without a mode nothing changes. Every page is under `/login`, so the sample's `isLoggedOut()` still holds.

| Mode | Page | Behavior |
|---|---|---|
| `totp` | `/login/totp`: field "Authenticator code", button "Verify" | Accepts the current and previous step. Refuses a step at or below the last one accepted |
| `sent-code` | `/login/code`: field "Message code", button "Verify" | Passes a random six-digit code to `onCode`. It works once |
| `approval` | `/login/approve`: text "Approve this sign-in on your phone" | Counts one request. A script fetches `/login/approve/status` every 250 ms, then moves on. Declined goes to `/login?declined` |
| `challenge` | `/login/challenge`: button "I am a person" | Pressing it signs in |
| `popup` (tests only) | `/login` gains a button "Company login" | Opens `http://localhost:<port>/sso`, which has the username and password form, sets cookie `idp=1` and `localStorage.idp`, and returns through a single-use ticket to `/login/sso` on `127.0.0.1`. That signs in, sends the opener to `/invoices` and closes |

A refused code shows its page again with `role="alert"`, and counts in `failedLogins`. A declined approval shows the login form with `role="alert"`. `/__phone` lists waiting requests with "Approve" and "Decline" buttons. `/__phone` and the status address don't count as page loads and aren't affected by the rate-limit controls.

- [ ] **Step 1: Write failing tests** over plain `fetch`: one for each mode's success, a reused TOTP code refused, a wrong sent code refused, approve and decline through `/__phone`, `approvalRequests` counted once, `/__test/reset` keeps the mode, and `/invoices` redirects to `/login` while the second step is pending.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** `main.ts` accepts one of `--totp`, `--approval`, `--sent-code`, `--challenge`; anything else prints the usage and exits with 2. With `--totp` it prints `TOTP seed: JBSWY3DPEHPK3PXP`, with `--sent-code` it prints `Message to your phone: <code>`, and with `--approval` it prints the address of `/__phone`.
- [ ] **Step 4:** Run. Expected: PASS, including all earlier tests.
- [ ] **Step 5:** Commit `feat: add two-factor modes to the demo site`.

---

### Task 4: Asking the user

**Files:** Create `src/human.ts`, `src/terminal-prompts.ts`, `test/human.test.ts`, `test/terminal-prompts.test.ts`. Modify `src/errors.ts`, `src/cli/prompt.ts`, `src/index.ts`.

**Produces:**

```ts
class HumanActionRequiredError extends LempuyangError {
  readonly need: "approval" | "code" | "challenge";
  constructor(need: "approval" | "code" | "challenge", message?: string);   // a default message for each need
}

interface HumanRequest { site: string; account: string; message: string; expiresAt: Date; signal: AbortSignal }
interface HumanPrompts {
  showApproval(request: HumanRequest): Promise<void>;
  askForCode?(request: HumanRequest): Promise<string | null>;
}
interface Human {
  waitForApproval(message: string, options?: { timeoutMs?: number }): Promise<void>;
  askForCode(message: string): Promise<string>;
}

class LoginHuman implements Human {
  constructor(options: { site: string; account: string; prompts?: HumanPrompts; timeoutMs?: number; isLoggedOut(): Promise<boolean> });
  readonly codes: string[];                                   // every code received, for cleaning errors
  /** Shows the one approval this login may show. `failed` rejects if it couldn't be shown. */
  requestApproval(message: string, timeoutMs?: number): { expiresAt: number; failed: Promise<never>; done(): void };
  dispose(): void;                                            // aborts open requests
}
function terminalPrompts(): HumanPrompts;
```

`expiresAt` and `signal` are additions to the design: without them a terminal can't show the time left, or know when to stop.

- [ ] **Step 1: Write failing tests for `LoginHuman`:**
  - `waitForApproval` returns once `isLoggedOut()` answers `false`, asks once a second, and then aborts the request's `signal`.
  - It throws `need: "approval"` with no prompts, when time runs out, when `showApproval` rejects, and on a second approval in the same login. In that last case `showApproval` was called once.
  - A `showApproval` that never settles doesn't stop the wait, since a desktop dialog may stay open.
  - `askForCode` trims the answer and records it in `codes`. It throws `need: "code"` for `null`, an empty answer, no prompts, no `askForCode`, a rejection, time running out, and `dispose()`.
  - Errors don't include the text of a prompt's own error.
- [ ] **Step 2: Write failing tests for `terminalPrompts()`** against an internal `makeTerminalPrompts(io)`, with a fake output and fake timers:
  - The approval prints `demo wants you to approve this sign-in on your phone. Waiting... 1:58 left`. On a terminal it rewrites that line each second and ends it with a newline on abort. Otherwise it prints the line once.
  - Two simultaneous `askForCode` calls are asked one after the other. Reading both at once would send a code to the wrong site.
  - Ctrl+C gives `null`, and an abort closes the question.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - Time limits: the method's own `timeoutMs`, else the one given to `LoginHuman`, else 2 minutes for approval and 5 minutes for a code.
  - Prompts write to stderr, so they don't mix with a script's output. Give `question()` in `src/cli/prompt.ts` an output stream and an optional `signal`; the credentials commands keep using stdout.
  - Countdown timers use `unref()`.
  - Export `HumanActionRequiredError`, `terminalPrompts` and the types `Human`, `HumanPrompts`, `HumanRequest`.
- [ ] **Step 5:** Run. Expected: PASS. Add dc entries `one-approval-per-login` and `prompts-not-awaited`.
- [ ] **Step 6:** Commit `feat: ask the user for approvals and codes`.

---

### Task 5: Two-factor headless login

**Files:** Modify `src/api-base.ts`, `src/create-api.ts`, `src/headless-login.ts`, `src/login.ts`, `src/session.ts`, `src/index.ts`, `examples/demo-site/invoice-api.ts`, `test/helpers.ts`, `test/login.test.ts`, `test/types.test.ts`. Create `test/two-factor.test.ts`.

**Consumes:** `nextCode`, `LoginHuman`, the demo modes.
**Produces:** the design's `Credentials.totp`, `LoginForm.totp/sentCode/approval/challenge`, `ApiBase.human`, `CreateApiOptions.prompts` and `AuthenticateOptions`, and internally:

```ts
function headlessLogin(page: Page, credentials: Credentials, form: LoginForm, human: LoginHuman, isLoggedOut: () => Promise<boolean>): Promise<void>;
// InstanceBinding gains human?: LoginHuman, set only during login
// LoginInput: credentials becomes StoredCredentials; adds prompts?: HumanPrompts, humanTimeoutMs?: number, accountId: string (AccountStore.folder)
// SessionManager.authenticate(options?: AuthenticateOptions), CallRunner.authenticate(options?: AuthenticateOptions)
```

`headed` is in the type from this task on, and throws `LempuyangError("Visible login isn't built yet.")` until Task 6.

The loop after the password is submitted checks in this order:

```text
deadline = now + form.timeoutMs (15 s)
repeat until deadline:
  page closed                        -> LoginFailedError rejected
  rejected visible                   -> approval waiting ? HumanActionRequiredError approval : LoginFailedError rejected
  signed in                          -> return
  challenge visible                  -> HumanActionRequiredError challenge
  totp field visible, not used yet   -> no seed ? HumanActionRequiredError code : fill, submit; approval no longer waiting; deadline = now + 15 s
  sentCode field visible, not used   -> human.askForCode(), fill, submit; approval no longer waiting; deadline = now + 15 s
  approval visible, not asked yet    -> human.requestApproval(); approval waiting; deadline = its expiresAt
  wait 100 ms, or 1 s while an approval is waiting
at deadline                          -> approval waiting ? HumanActionRequiredError approval : LoginFailedError rejected
```

Each kind is handled once. A field that is still visible after its code was submitted is a slow or refused code, never a reason to send another.

- [ ] **Step 1: Extend `demoSetup()`** with `{ mode?, seed?, storeSeed?: boolean, onCode? }`, and add `phone(answer: "approve" | "decline")`, which waits until `/__phone` lists a request. Give `InvoiceApiImpl` the four new locators.
- [ ] **Step 2: Write failing tests:**
  - TOTP with a stored seed: the call works with no prompt. Without a stored seed: `need: "code"`.
  - Two logins in one period (`otpauth://` seed with `period=5`) both succeed.
  - A wrong seed: `reason: "rejected"`, `failedLogins` is 1, and stays 1 after another call.
  - Approval: approved signs in; declined and timed out give `need: "approval"`. Time out with `authenticate({ timeoutMs: 1500 })`.
  - After a missed approval, ten more calls leave `approvalRequests` at 1. `authenticate()` makes it 2.
  - Ten parallel first calls that need approval cause one request and all succeed.
  - A sent code is asked for once and works. Cancelling gives `need: "code"`. A wrong one gives `rejected`.
  - Without `prompts`, approval and sent code give the right `need`. A challenge gives `need: "challenge"` after one password.
  - Approval followed by a TOTP field works. Use a small `data:` page like the one in `test/login.test.ts`.
  - The popup login works with a `login()` that handles the `popup` event. No saved cookie or origin belongs to `localhost`.
  - A `HumanActionRequiredError` thrown by an author's `login()` keeps its `need` and blocks later calls. If its message contains a code or the password, that text is replaced.
  - A `login()` that throws an error containing the code it got from `totp()`: the code is replaced. The seed is in no error or file. Extend `test/data-protection.test.ts` for the file part.
  - `this.human` in an ordinary method throws a `LempuyangError` that says it exists only inside `login()`.
  - `close()` during an unanswered code prompt finishes once the time limit has passed.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - `headlessLogin()`'s catch after the submit must let `HumanActionRequiredError` through as well as `RateLimitedError`.
  - `performLogin()` cleans messages of the username, password, seed, issued codes and `human.codes`, rebuilds a `HumanActionRequiredError` with the same `need`, and calls `human.dispose()` in `finally`.
  - In `SessionManager`, replace `rejected` with `blocked: LoginFailedError | HumanActionRequiredError | null`, cleared by `authenticate()`. Throw a new error of the same kind each time.
  - Remove the `@ts-expect-error` on `authenticate({ headed: true })`.
- [ ] **Step 5:** Run `mise run test` three times. Expected: PASS each time.
- [ ] **Step 6:** Update dc entry `after-submit`; add `handle-each-step-once`. Run `mise run lint`.
- [ ] **Step 7:** Commit `feat: sign in with codes and approvals`.

---

### Task 6: Visible login

**Files:** Create `src/visible-login.ts`, `test/visible-login.test.ts`. Modify `src/login.ts`, `src/session.ts`.

**Consumes:** `LoginInput`, `LoginHuman`, `openPage`.
**Produces:**

```ts
// in login.ts, shared by both kinds of login
function captureState(context: BrowserContext, options: CreateApiOptions): Promise<StorageState>;
// in visible-login.ts
function performVisibleLogin(input: Omit<LoginInput, "credentials"> & {
  credentials: StoredCredentials | null;
  timeoutMs?: number;                 // default 5 minutes, counted from when login() ends
  pollMs?: number;                    // default 1000
}): Promise<StorageState>;            // closes the context, not the browser
```

Behavior, beyond the spec's five steps:

- `login()` runs once, and any failure except `RateLimitedError` leaves the window to the person.
- A check that throws, such as on an error page, counts as signed out.
- After a confirmation tab turns out to be signed out, confirm again only when the person's page has navigated or 15 seconds have passed.
- The person closing the page or the window ends it at once, also during `login()` and during a confirmation.
- Closing and running out of time give `need: "challenge"`, which blocks later calls like any other missed request.

- [ ] **Step 1: Write failing tests** for `performVisibleLogin` with a headless browser and `pollMs: 50`, so that no windows appear. The test's `login()` stores its `page`, and the test plays the person:
  - In `challenge` mode, pressing "I am a person" gives a state with the session cookie, and the password was submitted once.
  - With `credentials: null` it opens `startPath` and never calls `login()`. The person fills in the form.
  - It doesn't navigate the person's page after `login()` ends.
  - An `isLoggedOut()` that wrongly answers `false` on `/login/challenge`: at most one confirmation load in the next 2 seconds, and the window stays open.
  - Closing the page, and `timeoutMs: 500`, throw `HumanActionRequiredError`.
- [ ] **Step 2: Write failing tests** through `createApi()` with a real window, two in all:
  - `authenticate({ headed: true })` in `challenge` mode, then `getInvoices()` works headlessly with one login in total. Repeat with the stored credentials deleted and a new `createApi()`.
  - Running out of time leaves no visible browser. Spy on `chromium.launch` to get the browser, and expect `isConnected()` to be `false`.
- [ ] **Step 3:** Run. Expected: FAIL.
- [ ] **Step 4: Implement.** `SessionManager` launches a second browser with `{ channel: "chromium", ...options.launch, headless: false }` and closes it in `finally`. It treats `CredentialsMissingError` as `null` credentials for a visible login only. The rest is the same as after a headless login: `replace()`, then the queued save.
- [ ] **Step 5:** Run `mise run test` three times. Expected: PASS each time.
- [ ] **Step 6:** Add dc entry `confirm-in-second-tab`. Run `mise run lint`.
- [ ] **Step 7:** Commit `feat: add visible login`.

---

### Task 7: Demo, documents and final check

**Files:** Create `examples/demo-site/demo-login.ts`, `test/demo-login.test.ts`. Modify `mise.toml`, `README.md`, `docs/design.md`, `docs/milestones/02-totp-and-human-fallback.md`.

**Produces:** `runDemoLogin(options: DemoOptions & { prompts: HumanPrompts; headed: boolean }): Promise<number>`, the exit code. Site `demo`, port 4717 when run directly. mise task `demo-login`.

- [ ] **Step 1: Write failing tests:** in `totp` mode it prints only `Listed 3 invoices.` In `approval` mode, after approving, it prints `Approved. Listed 3 invoices.` In `challenge` mode it prints a line starting with `HumanActionRequiredError` that names `mise run demo-login -- --headed`, and returns 1. A site that isn't running and missing credentials give the same lines as `demoCommand()`; share that code.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Wrap `terminalPrompts()` to notice whether an approval was shown.
- [ ] **Step 4: Go through the four demos by hand**, following only the milestone's text, starting from `credentials delete demo`. Check that `mise run demo-site -- --totp` passes its flag on. The prompts and the visible window need a person, so ask the user to do those steps.
- [ ] **Step 5: README:** remove "Username and password logins only", add the seed prompt, the new `LoginForm` fields, `prompts` with `terminalPrompts()`, `authenticate({ headed: true })`, the new error, the four demos, and that a stored seed weakens two-factor login.
- [ ] **Step 6: Design:** change the status line. Remove the "Milestone 2" marks from what is now built. Add `expiresAt` and `signal` to `HumanPrompts`, "Checked in milestone 2" with the table above, the user agent limit under "Known limits", the seed prompt's keep and remove answers, and that `this.human` exists only inside `login()`.
- [ ] **Step 7:** Name the test that covers each acceptance test in the milestone. List any that has none, and add it.
- [ ] **Step 8:** Run `mise run build`, `mise run test` and `mise run lint`. Expected: all exit 0. Confirm with `git status` and `git grep` that nothing from `.ignore/` is tracked or named.
- [ ] **Step 9:** Commit `feat: add two-factor demos and documentation`. Ask the user how to merge.

---

## Decisions made here that the spec doesn't state

- `HumanPrompts` requests carry `expiresAt` and `signal`.
- A code prompt has a time limit of 5 minutes. `authenticate({ timeoutMs })` also applies to headless approvals and codes.
- A code the site refuses counts as rejected credentials. A mistyped SMS code therefore needs `authenticate()`, because the password was already sent.
- `credentials set` keeps a stored seed when the username is unchanged and the answer is empty.
- Terminal prompts go to stderr.
- The last TOTP step is remembered for the life of the program. Milestone 5 makes it survive a restart.
- The demo site has a fifth, test-only mode for the popup login.
