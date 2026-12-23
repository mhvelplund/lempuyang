# Lempuyang

A TypeScript framework for putting a typed API in front of a website that doesn't offer one. You write one class that
scrapes with ordinary Playwright. Callers use it as a typed object, and login, saved sessions and re-login happen by
themselves, headlessly.

## Limits

- **Personal use.** It gives one person access to what their own accounts can already see. It isn't for bulk collection
  or republishing.
- **No evasion.** It doesn't solve CAPTCHAs or disguise the browser. A site that refuses automated browsers isn't
  supported.
- **Check each site's terms.** Paying for access doesn't always include automated use. That decision is yours.
- **Windows 11 and Linux.** Passkeys aren't supported.

See the [developer documentation](docs/index.md) and the [milestones](docs/milestones/README.md).

## Setup

Install [mise](https://mise.jdx.dev/). It installs everything else.

```text
mise trust
mise install
mise run setup
mise run build
```

`mise trust` allows mise to read this folder's `mise.toml`.

On Linux, install Chromium's system libraries too, which asks for your password:

```text
npx playwright install-deps chromium
```

On a Linux desktop, credentials go into the keyring you already have: any Secret Service, such as GNOME Keyring,
KWallet or KeePassXC. A machine without a desktop has none, and needs a [vault](#linux-servers). Building lempuyang
needs an x86-64 machine; the built package also runs on ARM.

## Linux servers

A server has no desktop keyring, so lempuyang keeps its secrets in a *vault*: encrypted files that open with a
passphrase. Create it once, before storing any credentials:

```text
lempuyang vault create              # Asks for a passphrase of at least 12 characters
lempuyang credentials set acme
```

**After each reboot,** log in, for example over SSH, and unlock it:

```text
lempuyang vault unlock
```

A program that needs a secret while the vault is locked gets `SecretsLockedError`. It works on its next call after the
unlock, without a restart. `lempuyang vault lock` locks the vault again. A program that is already signed in keeps
working until it needs a secret, such as to log in again.

The unlocked key is held in memory, under `/run/user/<uid>/`. Linux removes that folder when you log out, unless the
user *lingers*, so turn that on once:

```text
loginctl enable-linger
```

A lingering user's `systemctl --user` services also start at boot. For example, in
`~/.config/systemd/user/invoices.service`:

```ini
[Unit]
Description=Invoice tool

[Service]
ExecStart=/usr/bin/node /home/ann/invoices/server.js
Restart=on-failure

[Install]
WantedBy=default.target
```

```text
systemctl --user enable --now invoices
```

Know what the vault doesn't do:

- **There is no way back from a forgotten passphrase.** Delete the `vault` folder in `~/.local/share/lempuyang/`, then
  create a new vault and enter the credentials again.
- **Memory can be written to swap.** Encrypt the server's swap, or use none.
- **An unlocked vault can be read by other programs of the same user.** Run the tools as their own user.
- **The vault replaces the keyring** of that user. Credentials stored in a desktop's keyring are no longer used.

## Demo

A small fake invoice site is included. Store its made-up credentials once, typing `demo` and `correct-horse` when asked:

```text
node dist/cli/main.js credentials set demo
```

Start the site in one terminal, then run the demo in another:

```text
mise run demo-site
mise run demo
```

Expected output:

```text
1. Listed 3 invoices                      (logins so far: 1)
2. Listed 3 invoices from a new browser   (logins so far: 1)
3. Expired the session on the server
4. Listed 3 invoices                      (logins so far: 2)
5. Expired the session, updated INV-002   (logins so far: 3, updates: 1)
6. Session ended during an update: SessionExpiredError (updates: 2, not 3)
```

Remove the demo's credentials and saved session with `node dist/cli/main.js credentials delete demo`.

### Two-factor demos

Run `mise run build` first. Restart the demo site with one of the flags below, and run `mise run demo-login` in another
terminal.

| Start the site with                 | What happens                                                                                                                                                   |
|-------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `mise run demo-site -- --totp`      | Store the printed seed with `credentials set demo`. The invoices are listed and nothing is typed.                                                              |
| `mise run demo-site -- --approval`  | Open `http://127.0.0.1:4717/__phone`, which plays the phone, and press **Approve**.                                                                            |
| `mise run demo-site -- --sent-code` | The site prints a code, in place of an SMS. Type it when `demo-login` asks.                                                                                    |
| `mise run demo-site -- --challenge` | `demo-login` stops with `HumanActionRequiredError`. Run `mise run demo-login -- --headed`, press the button in the window, and the next run is headless again. |

## Writing an API

```ts
import { ApiBase, createApi, replaySafe, type Credentials } from "@mhvelplund/lempuyang";
import type { Page } from "playwright";

class InvoiceApiImpl extends ApiBase {
  protected async login(page: Page, credentials: Credentials): Promise<void> {
    await this.headlessLogin(page, credentials, {
      url: "/login",
      username: page.getByLabel("Username"),
      password: page.getByLabel("Password"),
      submit: page.getByRole("button", { name: "Sign in" }),
      rejected: page.getByRole("alert"),
    });
  }

  protected async isLoggedOut(page: Page): Promise<boolean> {
    return new URL(page.url()).pathname.startsWith("/login");
  }

  @replaySafe
  async getInvoiceIds(): Promise<string[]> {
    await this.page.goto("/invoices");
    return this.page.locator("tbody tr td:first-child").allTextContents();
  }

  async updateInvoice(id: string, amount: number): Promise<void> {
    const path = `/invoices/${encodeURIComponent(id)}`;
    await this.page.goto(path);
    await this.page.getByLabel("Amount").fill(String(amount));
    await this.page.getByRole("button", { name: "Save" }).click();
    await this.page.waitForURL((url) => url.pathname !== path);
  }
}

await using invoices = await createApi(InvoiceApiImpl, {
  site: "acme",
  account: "me",
  baseURL: "https://acme.example",
  startPath: "/invoices",
});
console.log(await invoices.getInvoiceIds());
```

The full sample is in [`examples/demo-site/invoice-api.ts`](examples/demo-site/invoice-api.ts). Node can't run
decorators directly, so compile with `tsc`.

### Rules for authors

- Public methods must return a promise. Others are left out of the wrapper's type.
- `authenticate`, `close` and `invalidate` are reserved.
- Constructors take no arguments, and class fields don't survive between calls.
- A field can't hold a function, such as `getX = async () => …`. `createApi()` throws. Write a method, or `#getX` for a
  private helper.
- `isLoggedOut()` answers for the current page, quickly. It returns `true` on every page that isn't usable as a
  signed-in user. It doesn't navigate or wait for elements.
- `startPath` must need a login.
- Mark a method `@replaySafe` only if running it twice is harmless.
- An update method must wait for the site's answer before it returns, or a login page that arrives later goes unnoticed.
- Extra pages you open through `this.context` are yours to close and check.

## Caching

A method marked `@cached()` keeps what it returns, so the same question doesn't load the site again.

```ts
import { cached, replaySafe } from "@mhvelplund/lempuyang";

// In the class:
@replaySafe
@cached({ maxAgeMs: 3_600_000 })
async getInvoices(): Promise<Invoice[]> { … }

// In the caller:
await invoices.invalidate("getInvoice", "INV-002");   // One result
await invoices.invalidate("getInvoices");             // One method's results
await invoices.invalidate();                          // Everything
```

- **A cached result can be out of date.** Without `maxAgeMs` it is kept until you invalidate it. Put the time it was
  read into the result if the reader needs to know.
- **A cached method must also be `@replaySafe`,** because a cached call doesn't run it. `createApi()` throws otherwise.
- **A hit does nothing else:** no browser, no login and no page load.
- **Arguments must be plain data:** strings, finite numbers, booleans, `null`, `undefined`, arrays and plain objects.
- **Results are copies.** Dates and maps survive, but an instance of a class comes back as a plain object.
- **`null` and `undefined` aren't kept,** and neither is a call that failed.
- **Raise `version`,** as in `@cached({ version: 2 })`, when the shape or parsing of a result changes.
- **A call through `this`,** from another method of the class, isn't cached.
- **Results are stored encrypted** in the account's data folder, or in `cacheDir` if you pass it to `createApi()`. A new
  username, or `credentials delete`, ends the use of old results. There is no size limit.

## Two-factor login

`headlessLogin()` also handles what a site may ask after the password. Name the ones your site shows:

```ts
await this.headlessLogin(page, credentials, {
  // url, username, password, submit and rejected as above
  totp: { code: page.getByLabel("Authenticator code"), submit: page.getByRole("button", { name: "Verify" }) },
  sentCode: { code: page.getByLabel("Message code"), submit: page.getByRole("button", { name: "Verify" }) },
  approval: page.getByText("Approve this sign-in on your phone"),
  challenge: page.getByRole("button", { name: "I am a person" }),
});
```

- **Authenticator codes** are made from a stored TOTP seed. `credentials set` asks for it, as a Base32 seed or an
  `otpauth://` link; press Enter to skip. When the username is unchanged, Enter keeps the stored seed and `-` removes
  it. `login()` gets `credentials.totp()`, never the seed. **A seed stored beside the password weakens two-factor
  login:** anyone who gets the keyring gets both factors.
- **Phone approvals and codes by message** need a way to reach you. Pass `prompts` to `createApi()`, such as
  `prompts: terminalPrompts()`. A login shows at most one approval.
- **Challenges** need a person at a browser. For development, `await invoices.authenticate({ headed: true })` opens a
  visible window, and works without stored credentials. If `login()` fails there, a warning says why. An ordinary call
  never opens one.

### Signing in by hand only

When a site's sign-in is too complex to automate safely, set `manualSignIn` to the command your user runs to sign in,
such as `manualSignIn: "npm run sign-in"`. Nothing then signs in without a window: a call that needs it ends with
`ManualSignInError`, which names the command, and no page is opened for the sign-in. The command should call
`authenticate({ headed: true })`, which still runs `login()` first if credentials are stored. Later calls, including
those of a program that is already running, use the session it saves. Stored credentials are then optional.

A login that needs steps of its own can use `this.human.waitForApproval()` and `this.human.askForCode()`, inside
`login()` only.

## Use with an AI assistant

An API can be offered to an assistant such as Claude as a set of tools, over MCP (Model Context Protocol). Before you
set it up:

- **Results leave your computer.** What a tool returns is sent to the assistant, and so to the company that runs it.
  Lempuyang encrypts what it saves, but that doesn't cover a result after it has been returned.
- **Website text can mislead an assistant.** A page can contain text written to trick it. Every result says that it came
  from a website, which reduces the risk but doesn't remove it. Lempuyang can't limit what the assistant does with its
  other tools.

### Writing the tools

The adapter is a separate entry point. It needs two more packages, `@modelcontextprotocol/server` and `zod`.

```ts
import { createApi } from "@mhvelplund/lempuyang";
import { describeTools, mcpPrompts, serveMcp } from "@mhvelplund/lempuyang/mcp";
import { z } from "zod";

const invoiceTools = describeTools<InvoiceApi>()({
  get_invoice: {
    description: "Get one invoice in full, including its lines.",
    effect: "reads",
    input: z.object({ id: z.string().describe("Invoice number, such as INV-002") }),
    call: (api, { id }) => api.getInvoice(id),
  },
});

const invoices = await createApi(InvoiceApiImpl, {
  site: "acme",
  baseURL: "https://acme.example",
  startPath: "/invoices",
  prompts: mcpPrompts(),
});

await serveMcp(invoices, invoiceTools, { name: "acme-invoices" });
```

- **Read-only by default.** Tools with `effect: "changes"` aren't offered unless you pass `allowChanges: true`.
- **Keep results small.** Return summaries from lists, and one full item from a second tool. A result over
  `maxResultChars` (40,000) is an error.
- **The API needs `mcpPrompts()`** as its `prompts`. It passes phone approvals on to the assistant, never codes.
- What a scraper throws or logs goes to standard error. The assistant gets a short, general message.

### Connecting Claude Code and Claude Desktop

Give the assistant the full paths of Node and your compiled script, because it may start the server from another folder:

```text
claude mcp add acme-invoices "C:\path\to\node.exe" "C:\path\to\server.js"
```

For Claude Desktop, add this to `%APPDATA%\Claude\claude_desktop_config.json`, and restart it:

```json
{ "mcpServers": { "acme-invoices": { "command": "C:\\path\\to\\node.exe", "args": ["C:\\path\\to\\server.js"] } } }
```

On Linux, use paths such as `/usr/bin/node`, and the file is `~/.config/Claude/claude_desktop_config.json`.

Store the credentials first, in a terminal. The assistant can't read or change them.

### Signing in

No tool opens a window. When the site wants an approval on your phone, the assistant says so: approve it, and tell the
assistant to continue. After a refused or missed sign-in, nothing tries again until the assistant calls the built-in
`sign_in` tool, which it is told to ask you about first. `sign_in` uses a session that another program has saved, if
there is one. A site that needs a code by message, or has a challenge, needs a sign-in from your own script. With
[`manualSignIn`](#signing-in-by-hand-only), the assistant asks you to run your command, then calls `sign_in`.

**Connect one program at a time.** Each starts its own server, and two could sign in at once.

### The demo

With the demo's credentials stored and `mise run demo-site` running in another terminal, print the setup command, then
run the line it prints for Claude Code:

```text
mise run demo-mcp-setup
```

Ask: *Which of my invoices is the largest, and what is it for?* Restart the site with `mise run demo-site -- --approval`
to see the approval. Then ask to change an invoice. No such tool is offered, but an assistant that can run commands may
write its own script with your stored credentials instead, so decline that. Remove the server with
`claude mcp remove demo-invoices`.

## Pacing

Page loads start at least a second apart (`minPageIntervalMs`), across parallel calls and including login. If the site
answers 429, or 503 with `Retry-After`, the call ends with `RateLimitedError` and isn't repeated. Until the time the
site gave, or 60 seconds, later calls wait if 30 seconds or less remain and otherwise fail.

Images and background requests aren't paced. Neither is `context.request`, so call `await this.waitForTurn()` before
using it. A popup's first load can't be delayed. Pacing covers one `createApi()` object, not separate programs.

## Credentials and data

```text
lempuyang credentials set <site> [--account <name>]
lempuyang credentials list
lempuyang credentials delete <site> [--account <name>]
lempuyang vault create
lempuyang vault unlock
lempuyang vault lock
```

In a clone, run these as `node dist/cli/main.js …`. Passwords are typed at a hidden prompt and never accepted as
arguments.

Credentials and one encryption key per account are kept in the system's keyring (Windows Credential Manager, or the
Secret Service on Linux), or in the [vault](#linux-servers). Sessions are stored encrypted in the data folder:

| System  | Data folder                                                                          |
|---------|--------------------------------------------------------------------------------------|
| Windows | `%LOCALAPPDATA%\lempuyang\`                                                          |
| Linux   | `~/.local/share/lempuyang/`, or `$XDG_DATA_HOME/lempuyang/` if that is an absolute path |

Only the target site's cookies and storage are saved, plus hosts named in `sessionHosts`. Other programs running as
your user can read the keyring, so this doesn't protect against malware in your own account. See
[data at rest](docs/state-and-integrations.md#data-at-rest).

## Errors

All extend `LempuyangError`.

| Error                                    | When                                                                     | What to do                                      |
|------------------------------------------|--------------------------------------------------------------------------|-------------------------------------------------|
| `SecretsLockedError`                     | The vault is locked                                                      | Run `lempuyang vault unlock`                    |
| `CredentialsMissingError`                | No stored credentials                                                    | Run the command in the message                  |
| `LoginFailedError`, `reason: "rejected"` | Still signed out after submitting                                        | Fix the credentials, then call `authenticate()` |
| `LoginFailedError`, `reason: "error"`    | `login()` failed otherwise, such as a changed form                       | The next call tries again                       |
| `HumanActionRequiredError`               | A person is needed and didn't, or couldn't, answer. `need` says for what | Call `authenticate()` when you're ready         |
| `ManualSignInError`                      | A sign-in is needed and `manualSignIn` is set. A kind of the one above   | Run the command in the message                  |
| `SessionExpiredError`                    | Signed out during a call that can't be repeated                          | Check `mayHavePartlyCompleted` before retrying  |
| `RateLimitedError`                       | The site asked for fewer requests                                        | Wait until `retryAt`                            |

## Development

`mise run build`, `mise run test` and `mise run lint`. Tests use only the demo site.

`mise run test-e2e` is the exception: it runs the scraper in
[`examples/web-scraping-dev/`](examples/web-scraping-dev/product-api.ts) against
[web-scraping.dev](https://web-scraping.dev/), a public practice site made for scrapers, with the account that site
publishes. It stores two temporary accounts in your keyring and removes them. The scraper is also a second example of
an API.

On Linux, `mise run test` needs a Secret Service. Without a desktop session, use a temporary one:

```text
dbus-run-session -- scripts/with-secret-service.sh mise run test
```
