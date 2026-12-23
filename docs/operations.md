# Operations and gotchas

[Index](index.md)

## Sharp edges

### Account lockout

The protection against repeated bad passwords is strongest inside `headlessLogin()`, where any failure after the click
counts as rejected. A `login()` that submits by itself and then throws (for example a `waitForURL` timeout on a wrong
password) is classed `reason: "error"` (`src/login.ts:performLogin`), and **the next call submits again**. In your own
`login()`, throw `LoginFailedError("rejected", …)` when the password may have been sent, or return and let the
framework's `isLoggedOut()` check reject it.

The other side of the same rule: inside `headlessLogin()` a broken selector or a slow site *after* the click looks like
a wrong password, with the message "The site didn't accept the credentials.", and blocks until `authenticate()`.

`authenticate()` clears the remembered refusal before it tries. If that attempt fails for another reason, the next
ordinary call may submit the credentials once more.

### Debugging a login

Login errors are replaced, without `cause` or the original stack, so that Playwright's messages can't carry the password
into logs. Don't "fix" this by attaching the original. Use `authenticate({ headed: true })`, which warns with a cleaned
message.

Secret removal covers login only. A method's errors and your own logging are untouched.

### Hidden coupling

| Coupling                                                        | Consequence                                                                               |
|-----------------------------------------------------------------|-------------------------------------------------------------------------------------------|
| Cache key has method name but no class                          | Two API classes with the same site, account and `baseURL` share entries                   |
| `credentials set` with a new username deletes the key           | Running programs keep the old session in memory until they next log in, and can't save it |
| Page pacing needs Chromium's CDP                                | Another browser type in `launch` can't work `[INFERRED]`                                  |
| `launch` is spread over the defaults                            | It can change the browser build or make calls visible                                     |
| `context` options apply to login and working contexts           | A change can alter what the site sees at both                                             |
| Invalidating anything bumps one counter                         | A result being fetched at that moment isn't cached, even for another method               |
| MCP relies on `mcpPrompts()` identity                           | A wrapper around those prompts is refused (`src/mcp/prompts.ts:approvalsOf`)              |
| The demo programs import from `src/`, including `createApiWith` | They aren't a model of package imports; the README is                                     |

### Concurrency and multiple processes

Within one object, the guards listed under [async boundaries](control-flow.md#async-boundaries) apply. Between processes
**there is no lock at all**:

- Each program logs in on its own, and may send its own phone request.
- The last one to save `session.bin` wins.
- Pacing, back-off, refusals and TOTP steps aren't shared, so two programs can submit the same TOTP code.
- `invalidate()` doesn't reach another program, which may still store a result it was reading.

Connect one program or assistant at a time. Milestone 5 plans a host process for this.

Identical cached calls made at the same moment each load the page.

## Known limits

- **Windows and Linux only.** Elsewhere, `defaultPlatform` throws. Passkeys aren't supported.
- **The vault can't protect what is in memory.** Swap can write the key to disk, other programs of the same user can read
  an unlocked vault, and a forgotten passphrase can't be recovered.
- **`dc` has no Linux ARM build,** so working on lempuyang needs x86-64. Using it doesn't.
- **Google sign-in doesn't work.** Google refused this browser even in a visible window `[UNVERIFIED]`.
- **Visible and headless differ.** A visible browser reports `Chrome` and the headless one `HeadlessChrome`, so a site
  that ties sessions to the user agent will refuse a session from a visible login `[UNVERIFIED]`.
- **`sessionStorage` isn't saved** `[UNVERIFIED]`.
- **Chromium's temporary folders under `%TEMP%` aren't encrypted.** Playwright removes them on close; a crash may leave
  them `[UNVERIFIED]`.
- **Encryption doesn't protect against your own user account.** Other programs running as you can read the keyring, and
  so the files. It protects copies, backups and other users.
- **A stored TOTP seed weakens two-factor login:** whoever gets the keyring has both factors.
- **A long change can be cut off** when an assistant's program closes: the server finishes running calls, but the
  program may kill it after a few seconds `[UNVERIFIED]`.
- **Read-only tools don't stop an assistant that can run commands.** It can write its own script that uses the stored
  credentials.
- **No diagnostics yet:** no traces, screenshots or structured log. Milestone 6 plans them.

## Tests

Vitest, on the compiled output, with a 30 s timeout for tests and hooks (120 s on Windows in CI). Tests use `createApiWith` with an in-memory `SecretStore` and a
temporary data folder, against `examples/demo-site/server.ts`; start from `test/helpers.ts`.

| Area                         | Files in `test/`                                                            |
|------------------------------|-----------------------------------------------------------------------------|
| Wrapper, types, decorators   | `wrapper`, `types`, `toolchain`                                             |
| Call sequence, expiry, close | `calls`, `scoped`                                                           |
| Login, two-factor, person    | `login`, `two-factor`, `human`, `visible-login`, `totp`, `terminal-prompts` |
| Storage and secrets          | `account`, `sealed-file`, `site-state`, `data-protection`, `keyring`, `cli` |
| Vault and platforms          | `vault`, `platform`                                                         |
| Cache                        | `cached`, `result-cache`                                                    |
| Pacing                       | `pacer`, `pacing`                                                           |
| MCP                          | `mcp-tools`, `mcp-sign-in`, `mcp-stdio`                                     |
| Demo                         | `demo-site`, `demo`, `demo-login`, `demo-mcp`                               |

- `test/types.test.ts` holds `@ts-expect-error` checks that **only the build verifies**.
- `test/keyring.test.ts` uses the **real** system keyring under a random service name and removes its entries. On Linux
  it fails without a Secret Service. `dbus-run-session -- scripts/with-secret-service.sh mise run test` makes a
  temporary one.
- Some tests run only on Linux (file modes, `defaultPlatform()` with a vault). The headed tests are skipped on Linux
  without a `DISPLAY`; CI provides one with `xvfb-run`.
- **The live test** (`test/e2e/`, `mise run test-e2e`) runs `examples/web-scraping-dev/` against web-scraping.dev with
  the real keyring and data folder. It is never retried, and `mise run test` doesn't include it.
- Spacing tests in `pacing` time when the pacer releases each load, and check that the site doesn't see it earlier. The
  gaps between arrivals also measure how busy the machine is, so they aren't asserted.
- Visible-login tests run the window logic against a headless browser.
- `test/visible-login.test.ts` has been seen to fail intermittently with `Timed out in waitUntil!`.

Gaps found by reading the tests' names and searching them (not by coverage measurement):

- Only the live test uses the real `createApi()` with the real keyring. No test of the refusal on other systems.
- No test with two processes, or two objects, sharing one account.
- No test of a custom `login()` that submits and then fails.
- No test of invalid `minPageIntervalMs`.
- A real assistant and a real phone are manual checks.

## Demos

| Command                                                                              | Shows                                                      |
|--------------------------------------------------------------------------------------|------------------------------------------------------------|
| `mise run demo-site` (add `-- --totp`, `--approval`, `--sent-code` or `--challenge`) | The fake site on `127.0.0.1:4717`                          |
| `mise run demo`                                                                      | Session reuse, re-login, and an update that isn't repeated |
| `mise run demo-login` (`-- --headed`)                                                | Each kind of second step                                   |
| `mise run demo-mcp-setup`                                                            | The line that adds the demo MCP server to Claude           |

Steps and expected output are in the [README](../README.md#demo). The demo site's test controls are under `/__test/`
(expire sessions, limit requests, break the next page, read counts), and `/__phone` plays the phone. A `popup` mode,
used only by tests, signs in through a second host.

## Working rules

A change is finished when:

1. `mise run build`, `mise run test` and `mise run lint` pass.
2. Non-obvious decisions have a director's comment.
3. The README covers anything new a user can do.
4. These pages describe the new behavior.

Also:

- Automated tests use only the demo site, never a real website, and made-up credentials. The one exception is
  `mise run test-e2e`, which uses web-scraping.dev, a public practice site, with the account it publishes.
- Never print a secret, including in a failed assertion.
- Never commit a real site's name, personal details or real account data. Such notes go in `.ignore/`, which Git
  ignores.
- Add no CAPTCHA solving, browser disguise or other detection avoidance.
- Pin versions in `mise.toml` and `package-lock.json`.

### Director's commentary

Source comments stay short. The reasoning goes in an anchor in the source and its text in the root
[`.dc.yaml`](../.dc.yaml) ([format](https://github.com/mhvelplund/directors-comment/)).

- Record a decision when a reviewer would ask "why not another way?", or when a later edit could easily break it.
- State facts as facts and guesses as guesses.
- Only TypeScript files carry anchors, because only that delegate is installed. `dc lint` must pass.

## The reference project

A separate, unpublished project uses Lempuyang on a real site, through the public entry points only. It isn't in this
repository, so everything in this section is `[UNVERIFIED]`.

- It is never published, and the site is never named or described here: not in code, documents, commit messages or pull
  requests. Its notes are in `.ignore/reference-site/`.
- It only reads, spaces page loads at least two seconds apart, keeps result limits small, and stops at any challenge.
- Its tests never contact the live site.
- A site may forbid automation. An agent must not sign in to it or run the live demo unless asked.

A change the framework needs because of that site is described as a general feature and tested on the demo site.
