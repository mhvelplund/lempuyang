# Milestone 1: MVP

## Goal

An author writes one class for a site with a username and password form. Callers use it as a typed object. Login,
saved sessions and re-login are automatic and headless.

Encryption and re-login are included on purpose. Without the first, the MVP would write live sessions to disk in plain
text. Without the second, it would miss the point of the project.

## Demo

Set up once. Enter `demo` and `correct-horse` when asked:

```text
mise install
mise run setup
mise run build
node dist/cli/main.js credentials set demo
```

Start the site in one terminal, then run the demo in another:

```text
mise run demo-site
mise run demo
```

Expected output, with one line per step:

```text
1. Listed 3 invoices                      (logins so far: 1)
2. Listed 3 invoices from a new browser   (logins so far: 1)
3. Expired the session on the server
4. Listed 3 invoices                      (logins so far: 2)
5. Expired the session, updated INV-002   (logins so far: 3, updates: 1)
6. Session ended during an update: SessionExpiredError (updates: 2, not 3)
```

Step 2 shows that the saved session is reused. Step 4 shows re-login. Step 5 shows the check before an unsafe method.
Step 6 shows that an interrupted update isn't repeated.

## Scope

- `mise.toml` with Node, `dc`, `dc-typescript`, and the tasks `setup`, `build`, `test`, `lint`, `demo-site` and `demo`
- MIT `LICENSE`, `README.md`, `package.json`, TypeScript and Vitest configuration
- `ApiBase`, `createApi()`, `@replaySafe`, `headlessLogin()`, `authenticate()` without options, and `close()`
- Keyring storage and `credentials set`, `list` and `delete`
- Encrypted session files, holding only data for the target site and `sessionHosts`
- The full Chromium build, used headlessly
- Internal interfaces for the keyring and data folder, with only a Windows version
- Pacing of page loads, backing off, and `waitForTurn()`
- `CredentialsMissingError`, `LoginFailedError`, `SessionExpiredError` and `RateLimitedError`
- The demo site and its sample API

## Out of scope

TOTP, prompts to the user, visible browser, Linux, traces, sharing a session between processes, publishing to npm.
`LoginForm.totp`, `LoginForm.sentCode`, `LoginForm.approval`, `LoginForm.challenge`, `Credentials.totp`, `ApiBase.human`,
`CreateApiOptions.prompts` and the options of `authenticate()` are left out of the types until milestone 2.

## Interfaces added

Everything under [Public interface](../design.md#public-interface) except the parts marked for milestone 2.

One internal interface keeps the keyring replaceable in unit tests. It is not exported:

```ts
interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
  /** Names only. Never returns secrets. */
  list(): Promise<string[]>;
}
```

The data folder and the keyring service name can also be replaced internally, so tests never touch a user's own data.

## Demo site

A single Node program using `node:http`, with all data in memory. It listens on `127.0.0.1:4717`.

| Route | Behavior |
|---|---|
| `GET /login`, `POST /login` | Form login. Success sets the cookie and redirects to `/invoices`. Failure shows the form with an error. A signed-in `GET` redirects to `/invoices`. |
| `GET /invoices` | A table of three invoices, `INV-001` to `INV-003` |
| `GET /invoices/:id`, `POST /invoices/:id` | Edit form and update |
| `POST /__test/expire-sessions` | Ends every session |
| `POST /__test/expire-during-next-update` | Accepts the next update, ends the session, then redirects to `/login` |
| `POST /__test/limit-requests` | Answers the next page load with 429, with or without `Retry-After` |
| `POST /__test/reset`, `GET /__test/stats` | Reset the data; count logins, failed logins and updates |

Signed-out requests redirect to `/login`. The session cookie is `HttpOnly` and has **no expiry date**, because this is
the case a browser profile can lose.

## Tasks

1. **Check the risks** below with small throwaway tests.
2. Create `mise.toml`, the package files, `LICENSE` and an empty passing test.
3. Build the demo site with its test controls.
4. Build the secret store: the keyring version and an in-memory one for tests.
5. Build the encrypted file store: keys, format, atomic writing and rejection of damaged files.
6. Build the credentials commands.
7. Build `ApiBase`, `@replaySafe` and the wrapper, without login. Cover the proxy and type rules.
8. Build login: separate context, `headlessLogin()`, verification, error cleaning, dropping other sites' data, saving.
9. Build the full call sequence: check before unsafe methods, check afterwards, re-login, one repeat, generations.
10. Build pacing and backing off.
11. Write the sample API, the demo script and the README.

## Acceptance tests

**Wrapper**

- A method added to an implementation is wrapped with no other change.
- `await createApi(...)` returns the wrapper, and `then` on it is `undefined`.
- A public method that doesn't return a promise fails to compile (a type test).
- Defining `authenticate` or `close` on an implementation makes `createApi()` throw.
- `this.page` on an object made with `new` throws an error that mentions `createApi()`.
- Two parallel calls get different pages. An internal `this.x()` call uses the same page.

**Login and expiry**

- The first call logs in once. Ten parallel first calls also log in once.
- A second `createApi()` reuses the saved session without logging in.
- An expired session causes one login and one repeat of a `@replaySafe` method.
- Ten parallel calls that find the session expired cause one login.
- A method that returns `[]` from the login page is repeated, and doesn't return `[]`.
- An update after an overnight expiry works and is sent once.
- A session that ends during an update throws `SessionExpiredError` with `mayHavePartlyCompleted: true`, and the update
  count is one.
- A wrong password causes exactly one attempt. The next call fails without another attempt.
- A method's own error reaches the caller unchanged while the session is valid.

**Pacing**

- With the default setting, five parallel calls start their page loads at least one second apart. With 0, they don't
  wait.
- Login pages are paced too.
- A 429 ends the call with `RateLimitedError`, and its `retryAt` matches `Retry-After`. Without that header it is 60
  seconds ahead.
- Before `retryAt`, calls wait or fail as designed, and the site receives no request.
- A `@replaySafe` method isn't repeated after a 429. A 429 during login doesn't count as rejected credentials.
- With pacing on, the browser still uses its cache: a cacheable file is requested once for two page loads.

**Data protection**

- After a full run, no file in the data folder contains the password, the username or the session cookie's value.
- An altered file, a missing key and a file copied from another account each cause a fresh login, not a crash.
- After a login that also sets cookies and local storage on a second host, the saved session contains neither. With that
  host in `sessionHosts`, it contains both. Use `localhost` and `127.0.0.1` as the two hosts.
- Writing the same session twice produces different bytes.
- An unavailable keyring makes the call fail and writes nothing.
- An error from a failed `fill()` during login doesn't contain the password.
- `credentials list` prints no secrets. `credentials delete` removes the credentials, the key and the files.

## Risks to check first

- **Decorators.** The installed TypeScript compiles standard decorators to code that the pinned Node can run, and Vitest
  can run them too. If Vitest can't, test the compiled output.
- **Keyring.** `@napi-rs/keyring` can store, read, list and delete on Windows 11. Find out how many characters fit in
  one entry.
- **`mise.toml`.** Both `dc` executables install from the given links, get the right names, and `dc lint` finds the
  TypeScript delegate.
- **Sessions.** `storageState()` keeps a cookie that has no expiry date, and a new context accepts it.
- **Browser build.** Find the setting that runs the full Chromium headlessly, and an install step that skips the smaller
  build. Playwright's `channel: "chromium"` is the expected answer.
- **Pacing without losing the cache.** Playwright's `route()` is believed to turn off the browser's cache, which would
  add load instead of reducing it. Check this. The likely alternative is Chromium's own `Fetch` commands through a CDP
  session, limited to page loads. Popups must be covered too.
- **Temporary files.** Record what Chromium writes to disk during a run, and whether Playwright removes it on close.
  Correct the design if it differs.
- **Error text.** Confirm that a failed `fill()` can reveal the value, so the redaction test is a real one.
