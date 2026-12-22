# Milestone 2: TOTP and human fallback

## Goal

Sites with two-factor login work headlessly. When a site needs the user, lempuyang asks in text: approve this on your
phone, or type the code you were sent. That works in a terminal, a desktop tool or over SSH.

## Demo

First run `mise run build`. Each time `credentials set demo` asks, the username is `demo` and the password
`correct-horse`.

**Automatic codes.** Start the demo site with two-factor login. It prints a TOTP seed:

```text
mise run demo-site -- --totp
```

In another terminal, store the seed and run the demo:

```text
node dist/cli/main.js credentials set demo
mise run demo-login
```

Expected: the invoices are listed, and nothing is typed.

**Phone approval.** Restart the site with `mise run demo-site -- --approval`. Open `http://127.0.0.1:4717/__phone` in any
browser; this page plays the part of the phone. Run `mise run demo-login` again. Expected:

```text
demo wants you to approve this sign-in on your phone. Waiting... 1:58 left
Approved. Listed 3 invoices.
```

**A code by message.** Restart with `--sent-code`. The site prints the code in its own terminal, in place of an SMS.
Expected: `demo-login` asks for the code, and lists the invoices after it is typed.

**A challenge.** Restart with `--challenge`. Expected: `demo-login` stops with `HumanActionRequiredError`. Then
`mise run demo-login -- --headed` opens a visible browser, the presenter presses the button, and the next run is headless
again. This is a fallback for development. [Milestone 5](05-phone-handover.md) replaces it for everyday use.

## Scope

- An optional TOTP seed in `credentials set`, given as a Base32 seed or an `otpauth://` link
- `Credentials.totp`, and `totp`, `sentCode`, `approval` and `challenge` in `LoginForm`
- `Human`, `HumanPrompts` and a ready-made `terminalPrompts()`
- `HumanActionRequiredError`
- `authenticate({ headed, timeoutMs })`
- The four modes of the demo site

## Out of scope

Passkeys, reading SMS or email automatically, completing a challenge without a window, and any automatic answer to a
CAPTCHA.

## Interfaces changed

As in the [design](../design.md#public-interface): `Credentials.totp`, `LoginForm`, `ApiBase.human`,
`CreateApiOptions.prompts` and `AuthenticateOptions`. Also:

```ts
class HumanActionRequiredError extends LempuyangError {
  readonly need: "approval" | "code" | "challenge";
}

function terminalPrompts(): HumanPrompts;
```

Authors may throw `HumanActionRequiredError` from `login()`. They get TOTP codes and never see the seed.

## Behavior

### Automatic codes

Many sites refuse a code that has already been used. The framework remembers the last time step it used for each account.
If a new code would come from the same step, `totp()` waits for the next one, at most one period. It also waits if less
than three seconds of the current step remain. The digits, period and algorithm come from the `otpauth://` link. A bare
seed uses 6 digits, 30 seconds and SHA-1. **(designer's call)**

### Asking the user

- `waitForApproval()` calls `prompts.showApproval()`, then asks `isLoggedOut()` once a second until the page is signed
  in. The default limit is two minutes.
- `askForCode()` calls `prompts.askForCode()`. The code is used once, and never saved or logged.
- Without `prompts`, or without `askForCode` when a code is needed, the call ends with `HumanActionRequiredError`.

**One request per login.** A login attempt may show one approval. If it is declined or missed, or the user cancels, throw
`HumanActionRequiredError` and don't start another login until `authenticate()` is called. The site usually sends its
phone request as soon as the password is submitted, so not submitting it again is what prevents repeats.

### Results after submitting

`headlessLogin()` waits for the first of these: a TOTP field, a field for a sent code, `approval`, `challenge`,
`rejected`, or a page that isn't signed out. It repeats this after each step, because a site may ask for two things. A TOTP
field without a stored seed causes `HumanActionRequiredError`.

### Signing in through another service

A site may open a popup for signing in through another service, such as a company login. `login()` handles it with Playwright's `popup` event and may use
`this.human` while it is open. The stored credentials are then those of the other service, and its login data isn't saved.
See [Only the target site's session is saved](../design.md#only-the-target-sites-session-is-saved).

Prefer the site's own password with an authenticator app when it offers one. It needs nobody present, and avoids storing
the password of an account that opens many other sites. The other service may also refuse the browser, as
[Google does](../design.md#known-limits).

### Visible login

`authenticate({ headed: true })` is for development, and for a first look at a new site:

1. Open a separate visible window of the same browser build, starting from the last known session.
2. If credentials exist, run `login()`. If it fails, leave the browser open for the person, but don't submit the
   credentials again. If no credentials exist, open `startPath`.
3. Ask `isLoggedOut()` once a second. Don't navigate the person's page while they work.
4. When it answers `false` twice in a row, open `startPath` in a second tab to confirm. If that tab is still signed out,
   close it and keep waiting.
5. Save the session, close the window, and continue headlessly.

If the person closes the window or time runs out, throw `HumanActionRequiredError`. An ordinary call never opens a
window.

## Tasks

1. Check the risks below.
2. Add the four modes to the demo site. It must refuse a TOTP code that has already been used, and count approval
   requests.
3. Store and validate the seed. Reject an invalid one before saving.
4. Build code generation, with a replaceable clock for tests.
5. Build `Human`, `HumanPrompts` and `terminalPrompts()`.
6. Extend `headlessLogin()`.
7. Build visible login.
8. Extend error cleaning to cover codes and the seed.
9. Write the demos and the README section, including the note that a stored seed weakens two-factor login.

## Acceptance tests

- Codes match the test values published in RFC 6238.
- Two logins within one period use different codes, and both succeed.
- A login that needs a TOTP code works from a stored seed with no prompt.
- An approved request signs in. A declined one, and one that times out, throw `HumanActionRequiredError`.
- After a missed approval, ten more calls cause no new request. `authenticate()` causes one.
- Ten parallel calls that need approval cause one request.
- A sent code is asked for once and works. Cancelling throws `HumanActionRequiredError`.
- With no `prompts`, each kind of request throws `HumanActionRequiredError` with the right `need`.
- A login through a popup on a second host works, and that host's data isn't saved.
- A challenge throws `HumanActionRequiredError` after one attempt.
- After visible login, the next headless call works without logging in. It also works with no stored credentials.
- Closing the window, and running out of time, leave no browser running.
- An invalid seed is refused, and the error doesn't repeat it.
- The seed and codes don't appear in errors or files.

## Risks to check first

- The current interface of `otplib` 13, and whether it accepts a given time step. If it doesn't fit, TOTP is small
  enough to write with `node:crypto`.
- A session saved from a visible browser is accepted by a headless one. Some sites tie sessions to browser details. The
  demo site won't show this, but milestone 4 may.
- Whether the seed, username and password together always fit in one keyring entry.
