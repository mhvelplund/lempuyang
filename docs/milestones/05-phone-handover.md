# Milestone 5: Phone handover

## Goal

When a site shows a CAPTCHA or another challenge, the user completes it from their phone, wherever they are. Lempuyang's
headless browser then carries on. No window opens on the computer, and no app is installed for lempuyang.

This needs one process that keeps the browser open while the user responds. That *host process* also lets several
programs share one login.

## Demo

Set up the private network once, following the README. Then start the demo site with `mise run demo-site -- --challenge`
and the host process:

```text
mise run demo-host
```

Connect Claude Code to the host with the command it prints, and ask:

> Which of my invoices is the largest?

Expected:

1. Claude says that the site needs you, and that a message was sent to your phone.
2. The phone shows a notification. Its link opens a live picture of the challenge page.
3. The presenter taps the button on the phone. The page says "Done, you can close this".
4. Asked to continue, Claude answers.
5. Opening the same link again shows that it is no longer valid.

Then start a second assistant or script against the host. It uses the same session, and the demo site still counts one
login.

## Scope

- `lempuyang host`: one background process that owns the browser for the APIs in its configuration
- MCP over HTTP on this computer only, with an access token
- The protected handover page and a way to notify the user
- One owner for each account's session, and `AccountInUseError` for a second process
- Remembering rejected logins, unanswered prompts and the last TOTP step after a restart
- `sessions list` and `sessions clear`

## Out of scope

Other computers using the APIs, Linux, starting at boot (all in milestone 7), a native phone app, and handing over
anything other than a login.

## Interfaces added

A configuration file lists what the host offers:

```ts
export default defineHost({
  apis: {
    invoices: {
      open: (prompts) =>
        createApi(InvoiceApiImpl, { site: "demo", baseURL: "http://127.0.0.1:4717", prompts }),
      tools: invoiceTools,
    },
  },
  mcpPort: 4718,                // Default
  handover: {
    port: 4719,                 // Default
    publicUrl: "https://my-pc.example.ts.net",
    notify: ntfy({ topic: "…" }),
  },
});

interface Notifier {
  (message: { site: string; account: string; link: string }): Promise<void>;
}
```

```text
lempuyang host <config file>
lempuyang host token
lempuyang sessions list
lempuyang sessions clear <site> [--account <name>]
```

The host supplies `prompts`, so approvals and handovers work the same way for every API. `allowChanges` is set per API, and is off by default as in milestone 3.

## Behavior

### Host process

- It opens each API when first needed. All callers share that API object, so the rules for parallel calls and
  [pacing](../design.md#pacing) from milestone 1 apply to all of them together.
- MCP is available at `http://127.0.0.1:4718/<api name>`. Every request needs the token, which is created on first start
  and kept in the keyring.
- Any website open in the user's browser can try to call localhost. Refuse requests with an `Origin` header or an
  unexpected `Host` header, and compare the token in constant time.

**One owner per account.** The process that uses an account's session holds a lock until it closes. Another process gets
`AccountInUseError`, which says to use the host. This replaces complicated sharing of session files between processes.
**(designer's call)** The lock must be released by the operating system when its owner crashes.

**Unattended protection.** Store, encrypted like a session, that an account's credentials were rejected, or that a prompt
was declined or missed. After a restart the host still doesn't try again until `credentials set` or `authenticate()`.
Otherwise a restart loop could lock an account or flood the phone. Store the last TOTP step in the same way.

### Handover

1. `login()` throws `HumanActionRequiredError`, or `headlessLogin()` sees `challenge`. The host keeps the login page open.
2. It creates a link and sends it with `notify`. A program with a terminal may print the link too. An MCP tool only says
   that the user was notified, because the link gives control of a browser.
3. The user opens the link. The page shows the login page as a live picture, and passes on taps, typing and scrolling.
   Popups opened by the login page are shown too.
4. The host checks for completion in the same way as visible login in
   [milestone 2](02-totp-and-human-fallback.md#visible-login).
5. It saves the session, tells the phone, and closes the login page.

**Protecting the page.** Whoever has it controls a browser that is signing in:

- The handover listens on `127.0.0.1`, on its own port. A private network tool such as Tailscale forwards its HTTPS
  address to that port. Lempuyang never listens on a public address, and MCP isn't reachable this way.
- The link holds at least 128 random bits, after the `#`, so they don't reach server logs or link previews. Opening it
  exchanges them for a cookie limited to that page.
- A link works once, for one viewer, and expires after 10 minutes.
- It ends when the login completes, fails or times out.
- The viewer can only use the login page. There is no address bar and no access to other pages or APIs.
- Pictures and typed text are never saved or logged.
- Only one handover per account runs at a time. A missed one isn't repeated by itself.

**A person's help may not be enough.** A site can refuse the headless browser even when the user completes its challenge.
Then the site isn't supported.

## Tasks

1. Check the risks below.
2. Build the lock and `AccountInUseError`.
3. Store rejected logins, missed prompts and the last TOTP step.
4. Build the host process and MCP over HTTP, with the security checks first.
5. Build the live page against the demo site, on this computer.
6. Add links, expiry and the single viewer rule.
7. Add notifications and the private network guide.
8. Add accounts `alice` and `bob` to the demo site, and build the session commands.
9. Write the demo and README section. Tell users which services see the notification.

## Acceptance tests

**Host**

- Ten clients starting together cause one login.
- A second process that opens an account in use gets `AccountInUseError`. After the owner is killed, it succeeds.
- Two accounts never see each other's data.
- Missing token, wrong token, an `Origin` header and a wrong `Host` are each refused without calling a method.
- After a rejected login and a restart, no attempt is made. After `credentials set`, one is.
- After a missed prompt and a restart, no new prompt is sent.

**Handover**

- A second Playwright browser, standing in for the phone, completes the challenge. The waiting API then works headlessly.
- A used, expired, altered or missing link shows nothing of the browser.
- A second viewer is refused.
- Requests to the handover port can't reach MCP.
- No link, picture or typed text appears in logs, files or MCP results.
- If nobody answers, the browser page closes and `HumanActionRequiredError` follows.

The demo with a real phone is a manual check.

## Risks to check first

- **Live picture.** Find out whether Chromium's screencast works headlessly and is fast enough on a phone. Repeated
  screenshots are the fallback.
- **Typing on a phone.** Phone keyboards send text differently from desktop ones. Test autocorrect, passwords and
  characters such as æ, ø and å.
- **Lock.** Check that a named pipe works as a lock from Node on Windows and disappears when its owner is killed.
- **Private network.** Confirm that Tailscale can forward HTTPS to a localhost port on Windows, and which address the
  request appears to come from.
- **Notifications.** Choose the first service together with the user. The example uses ntfy. Its operator would see the
  site, the account and the link, although the link works only inside the private network.
- **MCP over HTTP.** Confirm that Claude Code and Claude Desktop can connect to a localhost address with a token.
