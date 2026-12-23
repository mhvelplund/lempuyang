# Control flow and key paths

[Index](index.md)

## Startup

`createApi()` picks the platform (`src/platform/index.ts:defaultPlatform`, which throws on systems other than Windows and Linux), then does the
checks and construction described under [configuration flow](architecture.md#configuration-flow). Nothing else happens
until the first call: the keyring is read, then the browser launched (`src/session.ts:SessionManager.prepare`). The key
is read first so that a broken keyring costs no login. A locked vault fails there too, with `SecretsLockedError`, and
nothing is remembered, so the next call works after `lempuyang vault unlock`.

On Linux every secret operation first checks whether a vault exists, and otherwise uses the Secret Service
(`src/platform/linux.ts:linuxPlatform`).

## A call

```mermaid
sequenceDiagram
  actor Caller
  participant W as Wrapper
  participant C as ResultCache
  participant R as runCall
  participant S as SessionManager
  participant I as API instance
  Caller->>W: method(args)
  opt cached method
    W->>C: read
    C-->>Caller: hit, returned at once
  end
  W->>R: run
  R->>S: ready(), then acquire()
  opt no usable context
    S->>S: load saved session, or log in
  end
  S-->>R: lease
  R->>I: new instance, new guarded page
  opt not replay-safe, and no fresh login
    R->>I: goto startPath, isLoggedOut?
    opt signed out
      R->>S: loginAfter(generation), take a new lease
    end
  end
  R->>I: run the method
  R->>I: isLoggedOut? (after success or failure)
  alt signed in
    R->>S: save(lease)
    R-->>Caller: result, or the method's own error
  else signed out, replay-safe, first time
    R->>S: loginAfter(generation)
    R->>I: run again on a new instance
  else signed out, not replay-safe
    R->>S: markExpired(generation)
    R-->>Caller: SessionExpiredError, mayHavePartlyCompleted true
  else signed out again after the repeat
    R-->>Caller: SessionExpiredError, mayHavePartlyCompleted false
  end
  W->>C: write a successful, non-null cached result
```

Points that the diagram compresses (`src/call.ts:runCall`):

- **The method's error waits for the session check.** If the page is signed out, the error is treated as expiry. If
  signed in, it reaches the caller unchanged, and the session is still saved.
- **If `isLoggedOut()` itself throws** after the method, the method's error wins if there was one.
- **A fresh login counts as the check.** `Lease.freshLogin` is set when this call waited for a login.
- **A `SessionExpiredError` for an unsafe method** carries the method's error as `cause`.
- **A server error page isn't expiry** unless `isLoggedOut()` says so.
- **A `HumanActionRequiredError` thrown by a method is just the method's error.** Only one thrown during a login is
  remembered. If the page also shows signed out, a replay-safe method logs in and runs again.

## Getting a signed-in context

`src/session.ts:SessionManager.ensure` and `start`:

1. A usable current context (not expired, browser connected) is used as it is.
2. If a login is already running, join it.
3. If a refusal is remembered, throw a new error of the same kind. No page is loaded, and a session that another program
   saved meanwhile is **not** read.
4. If the browser crashed, rebuild the context from the state in memory.
5. In a process with no context yet, load the saved session. It isn't verified here.
6. Otherwise log in.

A context that was marked expired goes straight to login; the file on disk isn't read again for it.

## Login

Login always runs in its own temporary context, so running calls keep theirs (`src/login.ts:performLogin`).

```mermaid
flowchart TD
  A[Read credentials from keyring] --> B[Temporary context from last known state]
  B --> C[Guarded page, new instance: login]
  C --> D[goto startPath]
  D --> E{isLoggedOut?}
  E -- no --> F[Capture state, drop other hosts]
  F --> G[New working context, next generation]
  G --> H[Encrypt and save]
  E -- yes --> X[LoginFailedError rejected]
  C -- throws --> Y{Which error?}
  Y -- RateLimitedError --> R[Passed on as it is]
  Y -- HumanActionRequiredError --> M[Cleaned, remembered]
  Y -- LoginFailedError --> K[Same reason, cleaned]
  Y -- anything else --> Z[LoginFailedError error, cleaned]
  X --> N[Remembered until authenticate]
  K -- rejected --> N
```

The last known state keeps "remember this device" cookies, which can avoid an extra challenge `[UNVERIFIED]`.

### The form, and what follows it

`src/headless-login.ts:headlessLogin`:

1. Open `form.url`. If the page isn't signed out, return without submitting.
2. Fill the username, press `next` if given, fill the password.
3. Trial-click `submit`. A changed form fails here as `reason: "error"`, before anything is sent.
4. Click `submit`. From here, **every failure except a rate limit or "a person is needed" is `reason: "rejected"`**.

Then it polls until one of these, restarting the 15 s clock after each code:

| Seen                | Result                                                                      |
|---------------------|-----------------------------------------------------------------------------|
| `rejected` locator  | Rejected; `HumanActionRequiredError("approval")` if an approval was pending |
| Page not signed out | Success                                                                     |
| `challenge`         | `HumanActionRequiredError("challenge")`                                     |
| `totp.code`         | Fill a generated code. Without a seed, `HumanActionRequiredError("code")`   |
| `sentCode.code`     | Ask the user with `human.askForCode`                                        |
| `approval`          | Show one request, wait up to 2 minutes                                      |
| Timeout             | Rejected, or "approval" if waiting for one                                  |

Each kind of step is answered at most once. A code the site refuses therefore counts as rejected credentials.

A `login()` of your own can use `this.human.waitForApproval()` and `this.human.askForCode()`. A popup, such as a company
login, is handled with Playwright's `popup` event; the stored credentials are then those of that service, and its
cookies are saved only if its host is in `sessionHosts`.

### One-use TOTP codes

`src/totp.ts:nextCode` never gives the same time step twice for one account and period in a process. It waits for the
next step if the current one was used or has under 3 seconds left. A bare seed means 6 digits, 30 seconds, SHA-1; an
`otpauth://totp` link sets its own. Seeds need at least 10 bytes.

### `authenticate()` and `signIn()`

|                                       | `authenticate()`          | `signIn()` (MCP `sign_in`)            |
|---------------------------------------|---------------------------|---------------------------------------|
| Waits for a running login first       | yes                       | yes, and stops there if it logged in  |
| Forgets a remembered refusal          | at once                   | only after checking the saved session |
| Uses a saved session that still works | no, always runs `login()` | yes, with no new login                |

`authenticate()` still submits no form if the site shows a signed-in page at the form's address.

With `manualSignIn` set, `SessionManager.login()` throws `ManualSignInError` for every login without a window, before
credentials are read or a page is opened. This covers calls, `authenticate()` and `signIn()`. Nothing is remembered, so
the next call can use a session saved in the meantime.

### Visible login

`authenticate({ headed: true })` (`src/visible-login.ts:performVisibleLogin`) is a fallback for development:

1. Open a second, visible browser from the last known state.
2. With credentials, run `login()`. If it fails, warn (unless a person was simply needed) and leave the window open.
   Without credentials, open `startPath`. Codes are typed in the window, so `askForCode` isn't passed on.
3. Poll `isLoggedOut()` once a second without navigating the person's page.
4. After two signed-in answers in a row, open `startPath` in a second tab to confirm. After a failed confirmation, wait
   for a navigation or 15 s before trying again.
5. Capture the state, close the window, continue headlessly.

Closing the window or running out of time gives `HumanActionRequiredError("challenge")`. An ordinary call never opens a
window, unless `launch.headless` is set to `false`.

## Async boundaries

- **One login at a time:** `SessionManager.pending`. No `await` may come between checking and setting it.
- **One save at a time:** `SessionManager.saving`, a promise chain.
- **One cache change at a time:** `ResultCache.changing`.
- **One page-load turn at a time:** `Pacer.queue`.
- **One terminal question at a time:** module-level `questions` in `src/terminal-prompts.ts`.
- **`showApproval()` is not awaited.** Only its rejection counts, because a dialog may stay open while the user approves
  on the phone.

## Errors and cancellation

**Abandoning a call** is internal, used by the MCP adapter. `src/scoped.ts:abandonable` rejects the caller's promise
with `CallAbandonedError` while the call still waits (for a login, a turn, the pre-check), and `runCall` then stops
before the method. Once the method runs, the call can't be abandoned. The login itself always continues.

**Closing** (`SessionManager.close`): refuse new calls, wait for running ones and any login, finish saving, close the
browser. Library callers have no way to cancel a call, and the framework puts no overall timeout on a method, so a
method that hangs also hangs `close()` `[INFERRED]`.

## Pacing

`src/pacing/pacer.ts:Pacer` and `src/pacing/page-guard.ts`:

- **Spacing:** page loads start at least `minPageIntervalMs` apart, across parallel calls and including login pages.
- **How:** Chromium's `Fetch` domain pauses main-frame document requests over a CDP session. Redirect hops and iframes
  use no turn, and the browser cache stays on (`test/pacing.test.ts`).
- **Popups:** the first load can't be paused; it is recorded so that the next one is spaced after it.
- **Back-off:** a navigation answered with 429, or 503 **with** `Retry-After`, ends the call with `RateLimitedError`.
  Until then (60 s if the site named no time), calls wait if 30 s or less remain and otherwise fail at once.
- **Never repeated,** even if `@replaySafe`, and during login it doesn't count as rejected credentials.
- **`mayHavePartlyCompleted`** is `true` if a method that isn't replay-safe had started.
- **Not paced:** images, background requests and `context.request`. A 429 to any of them isn't detected either, because
  only navigations are watched.
- **Scope:** one `createApi()` object. Two objects or two programs don't know about each other.

Waiting for a turn counts toward the 60 s navigation timeout, so a very long queue can still time out. Pacing prevents
accidents; it doesn't make automation acceptable to a site that forbids it.

## An assistant's call that needs a phone approval

```mermaid
sequenceDiagram
  actor U as User
  participant A as Assistant
  participant H as ToolHost
  participant R as runCall
  participant L as Login
  A->>H: tool call
  H->>R: scoped API with abort signal
  R->>L: needs a session
  L->>H: mcpPrompts.showApproval
  H->>R: abort, the call is abandoned
  H-->>A: ask the user to approve, then call again
  U->>L: approves on the phone
  L-->>L: saves the session
  A->>H: same tool call again
  H-->>A: result
```

The method of the abandoned call never runs, so a change can't happen twice. A call that arrives while an approval is
already waiting gives it 5 seconds before answering the same way (`src/mcp/server.ts:ToolHost.whileWatched`). The client
cancelling a request, or the server stopping, abandons waiting calls in the same way.
