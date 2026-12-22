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
- **Windows 11 only** so far. Passkeys aren't supported.

See the [design](docs/design.md) and the [milestones](docs/milestones/README.md).

## Setup

Install [mise](https://mise.jdx.dev/). It installs everything else.

```text
mise trust
mise install
mise run setup
mise run build
```

`mise trust` allows mise to read this folder's `mise.toml`.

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

| Start the site with | What happens |
|---|---|
| `mise run demo-site -- --totp` | Store the printed seed with `credentials set demo`. The invoices are listed and nothing is typed. |
| `mise run demo-site -- --approval` | Open `http://127.0.0.1:4717/__phone`, which plays the phone, and press **Approve**. |
| `mise run demo-site -- --sent-code` | The site prints a code, in place of an SMS. Type it when `demo-login` asks. |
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
- `authenticate` and `close` are reserved.
- Constructors take no arguments, and class fields don't survive between calls.
- A field can't hold a function, such as `getX = async () => …`. `createApi()` throws. Write a method, or `#getX` for a
  private helper.
- `isLoggedOut()` answers for the current page, quickly. It returns `true` on every page that isn't usable as a
  signed-in user. It doesn't navigate or wait for elements.
- `startPath` must need a login.
- Mark a method `@replaySafe` only if running it twice is harmless.
- An update method must wait for the site's answer before it returns, or a login page that arrives later goes unnoticed.
- Extra pages you open through `this.context` are yours to close and check.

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
  `otpauth://` link; press Enter to skip. When the username is unchanged, Enter keeps the stored seed and `-` removes it.
  `login()` gets `credentials.totp()`, never the seed. **A seed stored beside the password weakens two-factor login:**
  anyone who gets the keyring gets both factors.
- **Phone approvals and codes by message** need a way to reach you. Pass `prompts` to `createApi()`, such as
  `prompts: terminalPrompts()`. A login shows at most one approval.
- **Challenges** need a person at a browser. For development, `await invoices.authenticate({ headed: true })` opens a
  visible window, and works without stored credentials. If `login()` fails there, a warning says why. An ordinary call
  never opens one.

A login that needs steps of its own can use `this.human.waitForApproval()` and `this.human.askForCode()`, inside
`login()` only.

## Pacing

Page loads start at least a second apart (`minPageIntervalMs`), across parallel calls and including login. If the site
answers 429, or 503 with `Retry-After`, the call ends with `RateLimitedError` and isn't repeated. Until the time the site
gave, or 60 seconds, later calls wait if 30 seconds or less remain and otherwise fail.

Images and background requests aren't paced. Neither is `context.request`, so call `await this.waitForTurn()` before
using it. A popup's first load can't be delayed. Pacing covers one `createApi()` object, not separate programs.

## Credentials and data

```text
lempuyang credentials set <site> [--account <name>]
lempuyang credentials list
lempuyang credentials delete <site> [--account <name>]
```

In a clone, run these as `node dist/cli/main.js …`. Passwords are typed at a hidden prompt and never accepted as
arguments.

Credentials and one encryption key per account are kept in Windows Credential Manager. Sessions are stored encrypted in
`%LOCALAPPDATA%\lempuyang\`. Only the target site's cookies and storage are saved, plus hosts named in `sessionHosts`.
Other programs running as your Windows user can read the keyring, so this doesn't protect against malware in your own
account. See [data at rest](docs/design.md#data-at-rest).

## Errors

All extend `LempuyangError`.

| Error | When | What to do |
|---|---|---|
| `CredentialsMissingError` | No stored credentials | Run the command in the message |
| `LoginFailedError`, `reason: "rejected"` | Still signed out after submitting | Fix the credentials, then call `authenticate()` |
| `LoginFailedError`, `reason: "error"` | `login()` failed otherwise, such as a changed form | The next call tries again |
| `HumanActionRequiredError` | A person is needed and didn't, or couldn't, answer. `need` says for what | Call `authenticate()` when you're ready |
| `SessionExpiredError` | Signed out during a call that can't be repeated | Check `mayHavePartlyCompleted` before retrying |
| `RateLimitedError` | The site asked for fewer requests | Wait until `retryAt` |

## Development

`mise run build`, `mise run test` and `mise run lint`. Tests use only the demo site.
