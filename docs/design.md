# Lempuyang design

Lempuyang is a TypeScript framework for putting a typed API in front of a website that doesn't offer one. It is named
after [Pura Lempuyang Luhur], the gateway to heaven.

Status: milestones 1 to 4 are built; later milestones are design only. The build order is in [milestones].

Choices marked **(designer's call)** are the designer's own and were not requirements. They can be changed.

## Why

AI assistants could help with many everyday tasks, but many websites offer no API or MCP server for things their users
can already see, and have often paid for. Older business systems have the same gap.

Each time, the way around it is another scraper, and the painful part is always the same: sign in through a form, get a
cookie, notice when it expires, and start over.

Lempuyang solves that part once. An author describes the API as a TypeScript interface, scrapes with ordinary
Playwright, and writes a small `login()`. Scripts call it as a normal async object. Assistants use the same API as MCP
tools. Neither has to think about authentication.

Some of the tools that use it will have only a text interface, or run on servers. Lempuyang must therefore work without
a visible browser, and in the end also while the user's own computer is off.

## Goals

- A caller uses a scraped site through a plain TypeScript interface.
- Login is headless and automatic, including TOTP, and repeats itself when a session expires.
- Scraping methods contain no authentication code.
- Credentials live in the operating system's keyring.
- All Playwright data that the framework saves is encrypted.
- Playwright stays visible. Authors use its real objects and documentation.
- Normal use never needs a browser window. When a person is needed, they can answer in text or from their phone.
- Sites aren't overloaded by accident. Considerate pacing is the default.
- An assistant can use the same API as MCP tools, read-only unless the author decides otherwise.

## Non-goals

- Replacing or wrapping Playwright's API.
- Getting past CAPTCHAs, bot detection or checkpoints. The framework stops and asks for a human.
- macOS support. Windows 11 comes first, and Linux arrives with the always-on host in milestone 7.
- Use by other people. Lempuyang gives one person access to what their own accounts can already see. It isn't for bulk
  collection or republishing.
- A general web API. Only MCP is offered over HTTP, for the user's own machines.

## What would make this a failure

- A scraper author has to remember to do something for login to work.
- An update is submitted twice because the framework retried it.
- A login page is scraped and returned as an empty but successful result.
- An account is locked because the framework kept trying a bad password.
- Session data or a password is found in a plain file or a log.
- An assistant sees a password, or changes something on a site without the author having allowed it.
- A site is told that a person is browsing when software is.
- The user's phone is flooded with sign-in requests.

## Where it runs

| Milestones | Where the browser runs                                   | Who can use it                                 |
|------------|----------------------------------------------------------|------------------------------------------------|
| 1 to 4     | Inside the program that uses the API, on Windows         | That program, or one assistant                 |
| 5 and 6    | In one background process on Windows, the *host process* | Any program on that computer                   |
| 7          | In the host process on one always-on machine             | The user's other computers and servers as well |

Logins and sessions stay on the machine that runs the browser. They are never copied to each server.

Code that depends on the operating system (keyring, data folder, locking) sits behind small internal interfaces from
milestone 1, so that Linux can be added without touching the rest.

## Approaches considered

| Approach                                                 | For                                                                    | Against                                                                             |
|----------------------------------------------------------|------------------------------------------------------------------------|-------------------------------------------------------------------------------------|
| One class per API method, combined by the framework      | Strongest separation; scrapers can't see credentials                   | Many small classes; shared selectors need another home                              |
| One class per API, each method calls `withSession()`     | Familiar; matches the original diagram                                 | Forgetting one call silently disables re-login                                      |
| **One class per API, wrapped by the framework (chosen)** | Same shape as the diagram; every outside call is wrapped automatically | Some indirection; methods must be async; `login()` shares a class with the scrapers |

The third was chosen. `login()` stays on the API class. If a second API needs the same site, its author moves the login
code out then.

Two further options were rejected:

- **A decorator on every method, such as `@authenticated`.** It can be forgotten, which is the problem being solved.
- **Hiding re-login inside a wrapped `page`.** That would mean reimplementing part of Playwright.

### Reading a site's network traffic

Sometimes the useful data is in a site's own background requests and not in the page. Authors use Playwright for this
too, through `this.page` and `this.context`:

| Need                                      | Playwright feature                                        |
|-------------------------------------------|-----------------------------------------------------------|
| Read a response the page receives         | `page.waitForResponse()` or `page.on("response")`         |
| Change or block a request or response     | `page.route()` with `route.fetch()` and `route.fulfill()` |
| Send a request with the session's cookies | `context.request`                                         |
| Get data out of the page                  | The return value of `page.evaluate()`                     |

These work on [HTTPS traffic] without a certificate or a change to the hosts file.

**A man-in-the-middle proxy was considered and isn't included. (designer's call)** It would need a trusted root
certificate on the user's computer, would see every password in transit, and would add another place where session data
has to be protected. It becomes worth another look only for traffic that Playwright can't see, such as a desktop
program's.

A script running inside an ordinary browser page can be stopped by the site's content security policy from sending
results to localhost. With Playwright, results return over its own connection to the browser, so the policy doesn't
apply.

## Writing an API

```ts
interface InvoiceApi {
  getInvoices(): Promise<Invoice[]>;
  updateInvoice(invoice: Invoice): Promise<void>;
}

class InvoiceApiImpl extends ApiBase implements InvoiceApi {
  protected async login(page: Page, credentials: Credentials): Promise<void> {
    await this.headlessLogin(page, credentials, {
      url: "/login",
      username: page.getByLabel("Username"),
      password: page.getByLabel("Password"),
      submit: page.getByRole("button", { name: "Sign in" }),
    });
  }

  protected async isLoggedOut(page: Page): Promise<boolean> {
    return new URL(page.url()).pathname.startsWith("/login");
  }

  @replaySafe
  async getInvoices(): Promise<Invoice[]> {
    await this.page.goto("/invoices");
    // Ordinary Playwright from here on.
  }

  async updateInvoice(invoice: Invoice): Promise<void> {
    // Not marked, so the framework never repeats it.
  }
}
```

Using it:

```ts
await using invoices = await createApi(InvoiceApiImpl, {
  site: "acme",
  account: "me",
  baseURL: "https://acme.example",
  startPath: "/invoices",
});

const all = await invoices.getInvoices();
```

### Structure

```mermaid
classDiagram
  class InvoiceApi {
    <<interface>>
    +getInvoices() Promise~Invoice[]~
    +updateInvoice(invoice) Promise~void~
  }
  class ApiBase {
    <<abstract>>
    #page Page
    #context BrowserContext
    #login(page, credentials)*
    #isLoggedOut(page)*
    #headlessLogin(page, credentials, form)
  }
  class InvoiceApiImpl {
    #login(page, credentials)
    #isLoggedOut(page)
    +getInvoices()
    +updateInvoice(invoice)
  }
  class ApiSession {
    <<interface>>
    +authenticate(options)
    +close()
  }
  class Wrapper {
    <<returned by createApi>>
  }
  class Playwright
  ApiBase <|-- InvoiceApiImpl
  InvoiceApi <|.. InvoiceApiImpl
  InvoiceApi <|.. Wrapper
  ApiSession <|.. Wrapper
  Wrapper ..> InvoiceApiImpl : one new instance per call
  ApiBase ..> Playwright : exposes
```

The original diagram has a public `login()` on the base interface. Here callers use `authenticate()` instead, so it
isn't confused with the `login(page, credentials)` method that authors write. `headless_login()` in the diagram is
`headlessLogin()`.

## Public interface

```ts
interface Credentials {
  readonly username: string;
  readonly password: string;
  /** Returns a code that has not been used yet. Absent when no seed is stored. */
  readonly totp?: () => Promise<string>;
}

abstract class ApiBase {
  protected get page(): Page;
  protected get context(): BrowserContext;
  protected get human(): Human;                           // Only inside login()
  /** Wait for this site's next turn. Only needed before using context.request. */
  protected waitForTurn(): Promise<void>;
  protected abstract login(page: Page, credentials: Credentials): Promise<void>;
  protected abstract isLoggedOut(page: Page): Promise<boolean>;
  protected headlessLogin(page: Page, credentials: Credentials, form: LoginForm): Promise<void>;
}

interface LoginForm {
  url: string;
  username: Locator;
  password: Locator;
  submit: Locator;
  /** Pressed after the username when the password is on a second screen. */
  next?: Locator;
  /** Visible when the site has refused the credentials. Makes failure faster and clearer. */
  rejected?: Locator;
  /** Without submit, Enter is pressed. */
  totp?: { code: Locator; submit?: Locator };
  /** A field for a code sent by SMS or email. */
  sentCode?: { code: Locator; submit?: Locator };
  /** Visible while the site waits for approval on a phone. */
  approval?: Locator;
  /** Visible when the site shows something only a person at a browser can do. */
  challenge?: Locator;
  /** How long to wait for a result after submitting. Default 15 seconds. */
  timeoutMs?: number;
}

interface CreateApiOptions {
  site: string;                 // Keyring name for the site, such as "acme"
  account?: string;             // Default "default"
  baseURL: string;
  startPath?: string;           // Default "/". Must need a login.
  sessionHosts?: string[];      // Other hosts whose login data to keep. Default none.
  minPageIntervalMs?: number;   // Default 1000. Time between page loads.
  prompts?: HumanPrompts;       // How to reach the user. Default none.
  launch?: LaunchOptions;       // Passed to Playwright
  context?: Omit<BrowserContextOptions, "storageState" | "baseURL">;
  cacheDir?: string;            // Default "cache" in the account's data folder
}

interface ApiSession extends AsyncDisposable {
  authenticate(options?: AuthenticateOptions): Promise<void>;
  close(): Promise<void>;
}

interface ApiCache<A> {
  /** Everything, one method's results, or the result for these arguments. */
  invalidate<K extends keyof A & string>(
    method?: K,
    ...args: A[K] extends (...args: infer P) => any ? P | [] : never
  ): Promise<void>;
}

interface CachedOptions {
  maxAgeMs?: number;            // Default: kept until invalidated
  version?: number;             // Default 1. Raise it when the result's shape or parsing changes.
}

interface AuthenticateOptions {
  headed?: boolean;             // A fallback for development.
  timeoutMs?: number;           // Time for the human. Default 5 minutes, and 2 for a headless approval.
}

/** What login() uses. */
interface Human {
  /** Show a message, then wait until the page is signed in. */
  waitForApproval(message: string, options?: { timeoutMs?: number }): Promise<void>;
  askForCode(message: string): Promise<string>;
}

interface HumanRequest {
  site: string;
  account: string;
  message: string;
  expiresAt: Date;              // So that the time left can be shown
  signal: AbortSignal;          // Aborted when no answer is wanted any longer
}

/** What a program provides so that the user can be reached. */
interface HumanPrompts {
  showApproval(request: HumanRequest): Promise<void>;
  /** Left out by programs that must not handle codes, such as the MCP adapter. */
  askForCode?(request: HumanRequest): Promise<string | null>;
}

function createApi<T extends ApiBase>(
  implementation: new () => T,
  options: CreateApiOptions,
): Promise<ApiMethods<T> & ApiSession & ApiCache<ApiMethods<T>>>;

function replaySafe(method: Function, context: ClassMethodDecoratorContext): void;
function cached(options?: CachedOptions): (method: Function, context: ClassMethodDecoratorContext) => void;
```

### Rules for authors

- **Public methods must return a promise.** `ApiMethods<T>` leaves every other public member out, so calling such a
  method, or assigning the result to an interface that needs it, doesn't compile.
- **`authenticate`, `close` and `invalidate` are reserved.** `createApi()` throws if an implementation defines one.
- **A `@cached` method must also be `@replaySafe`,** and its arguments must be plain data: strings, finite numbers,
  booleans, `null`, `undefined`, arrays and plain objects.
- **Constructors take no arguments.** Class fields don't survive between calls.
- **Fields can't hold functions.** The wrapper offers only methods, but the types can't tell a method from a field such
  as `getX = async () => …`. `createApi()` therefore throws. A private helper can be a `#name` field.
- **`isLoggedOut()` answers for the current page, quickly.** It returns `true` on *every* page that isn't usable as a
  signed-in user: the login form, a TOTP prompt, a challenge. It must not navigate or wait for elements.
- **`startPath` must need a login.** On a page that looks the same to everyone, the check proves nothing.
- **Only mark a method `@replaySafe` if running it twice is harmless.** Forgetting the mark causes an error, never a
  duplicate update.
- **Extra pages are the author's job.** The framework checks `this.page`. An author who opens another page through
  `this.context` must close it and notice if it was signed out.

`this.page` and `this.context` throw a clear error on an object made with `new` instead of `createApi()`. Inside
`login()`, `this.page` is the login page.

### How wrapping works

`createApi()` returns a `Proxy`. It exposes the public methods found on the implementation's prototypes below `ApiBase`,
plus `authenticate`, `close`, `invalidate` and `Symbol.asyncDispose`. Any other property is `undefined`. That includes `then`: the
proxy is returned from an async function, so exposing `then` would make `await` treat it as a promise.

`login()` and `isLoggedOut()` are never exposed. Other methods marked `protected` or `private` are hidden by the types
only, because those words don't exist at runtime. Untyped JavaScript could still call one through the proxy, where it
would be wrapped like any other method. Authors who need real privacy can use `#name` methods.

A call such as `this.getInvoices()` inside `updateInvoice()` doesn't go through the proxy. It uses the same instance and
page, with no nested login.

`@replaySafe` uses standard decorators, not TypeScript's `experimentalDecorators`. It records the method function, so
the mark also works for inherited methods.

## What happens on a call

```mermaid
sequenceDiagram
  actor Caller
  participant W as Wrapper
  participant S as Session
  participant I as API instance
  participant Site
  Caller->>W: getInvoices()
  W->>S: get a signed-in context
  opt no saved session
    S->>I: login(page, credentials)
    I->>Site: submit the form
    S->>S: verify, encrypt and save
  end
  W->>I: new instance with its own page
  opt method is not replay-safe
    W->>Site: open startPath
    W->>S: log in again if signed out
  end
  W->>I: run the method
  I->>Site: ordinary Playwright
  W->>I: isLoggedOut(page)?
  alt still signed in
    W->>S: save the updated session
    W-->>Caller: result, or the method's own error
  else signed out and replay-safe
    W->>S: log in again
    W->>I: run once more on a new instance
    W-->>Caller: result
  else signed out and not replay-safe
    W-->>Caller: SessionExpiredError
  end
```

0. **For a `@cached` method, look in the cache.** A hit is returned at once: no browser, no credentials, no page turn,
   and also while the site has asked for fewer requests. After a miss the call goes on as below. A result that passed
   step 5, and isn't `null` or `undefined`, is stored, unless something was invalidated meanwhile or the key of the
   session that produced it is no longer the stored one. A result that can't be stored is still returned, with a warning.
   The entry is looked up by method name, `version`, `baseURL` and arguments. A call through `this` inside another method
   isn't cached.
1. **Get a signed-in browser context.** Start the browser on first use. Load the saved session, or log in if there isn't
   one.
2. **Make a new instance and page.** Parallel calls never share `this.page`.
3. **Check first when a repeat would be unsafe.** For a method not marked `@replaySafe`, open `startPath` and log in
   again if signed out. A session that expired overnight therefore doesn't break an update. This is skipped if this call
   has just logged in.
4. **Run the method.**
5. **Check `isLoggedOut()` whether the method succeeded or failed.** A login page can look like an empty invoice list.
6. **If signed out,** log in again and rerun a `@replaySafe` method once, on a new instance. If it is signed out again,
   throw `SessionExpiredError`. For any other method, mark the session as expired so the next call logs in, and throw
   `SessionExpiredError` with `mayHavePartlyCompleted: true`.
7. **Otherwise,** save the updated session, close the page, and return the result. The method's own errors pass through
   unchanged.

### Logging in

Login always runs in a separate, temporary browser context:

1. Create the context from the last known session, if there is one. This keeps "remember this device" cookies, which can
   avoid an extra challenge.
2. Read the credentials from the keyring and call `login()` on a new instance.
3. Open `startPath` and check `isLoggedOut()`. If still signed out, the login failed.
4. Capture the session and remove what belongs to other sites. Encrypt it, save it, and create a new working context
   from it.
5. Close the login context. Close the old working context when its last call ends.

Each working context has a number, its *generation*. If a call finds itself signed out but a newer generation already
exists, another call has already logged in: use that one and don't log in again. Calls that need a login at the same
time wait for the same attempt. Only the newest generation saves its session. **(designer's call)**

### Which browser

Signing in and later calls use the same full Chromium build. Playwright's default headless browser is a separate,
smaller build, which can behave differently from the one used for a visible login. Authors can choose another through
`launch`, such as their installed Chrome, and it is then used for both.

Window size and typing delay are ordinary Playwright settings, and authors may use them to get a consistent layout or to
suit a form. The framework doesn't change `navigator.webdriver`, the user agent or anything else that tells a site that
software is in control. **If a site refuses such a browser, lempuyang doesn't support that site.**

### Pacing

Scripts, and assistants in particular, can load pages much faster than a person. Lempuyang therefore spaces them out:

- **Spacing.** Page loads start at least `minPageIntervalMs` apart, one second by default. This applies across parallel
  calls and includes login pages. The first load of a popup can't be delayed. Authors can raise it for sensitive sites, or set it to 0 for the demo site and their
  own systems.
- **Backing off.** If a page load is answered with status 429 (too many requests), or with 503 and a `Retry-After`
  header, the call ends with `RateLimitedError`. Until the time the site gave, or for 60 seconds if it gave none, later
  calls don't contact the site. They wait if 30 seconds or less remain, and otherwise fail with the same error.
- **No automatic repeat.** A call ended this way is never repeated, even if it is `@replaySafe`. During login, it
  doesn't count as rejected credentials.

Waiting for a turn counts toward Playwright's navigation timeout, so the framework raises it to 60 seconds. A very long
queue of calls can still time out.

Only page loads are paced. What a page loads for itself, such as images and background requests, isn't. Neither is
`context.request`, so authors call `this.waitForTurn()` before using it.

Until milestone 5, pacing applies to one `createApi()` object. Two programs using the same site don't know about each
other. From then on, the host process paces them together.

Pacing prevents accidents. It can't stop someone who changes the setting or the code, and it doesn't make automation
acceptable to a site that forbids it. **(designer's call: the numbers)**

### Closing

`close()` refuses new calls, waits for running ones, then closes the browser. `await using` does this automatically.

### Authenticating and saving

`authenticate()` always runs one login attempt, even if the session may still be valid, and clears a remembered
rejection. If the site still shows a signed-in page at the login form's address, no form is submitted.

Saving the session is never allowed to fail a call. If it fails after a successful update, an error would invite the
caller to send the update again, so the framework emits a process warning with the error code only.

## Credentials

Credentials are kept in Windows Credential Manager through [`@napi-rs/keyring`]. `keytar`, the older common choice, has
had no new version for a long time.

| Keyring service | Name                           | Content                                             |
|-----------------|--------------------------------|-----------------------------------------------------|
| `lempuyang`     | `credentials:<site>:<account>` | JSON with username, password and optional TOTP seed |
| `lempuyang`     | `key:<site>:<account>`         | The 32-byte key for that account's files            |

`<site>` and `<account>` are passed through `encodeURIComponent`, so a colon in a name can't cause a clash.

They are managed from the command line. Secrets are typed at a hidden prompt and never accepted as arguments, because
arguments end up in shell history and process lists.

```text
lempuyang credentials set <site> [--account <name>]
lempuyang credentials list
lempuyang credentials delete <site> [--account <name>]
```

`list` prints names only. `delete` also removes that account's key and encrypted files. `set` deletes the saved session when the
username differs from the stored one, so that calls don't continue as the old user. It deletes the account's key with
it, and a session is only saved while its key is still stored, so a program that is already running can't write the old
session back. That program keeps the session in memory until it next logs in.

`set` also asks for an optional TOTP seed, after the password. When the username is unchanged and a seed is stored, an
empty answer keeps it and `-` removes it. A different username drops it, and `set` says when a seed was removed. The parsed seed is stored, not the link.

Site and account names ignore case, as Credential Manager does.

Credentials are passed as an argument to `login()`. The framework never puts them on `this`, in a log or in an error.
This is a guardrail, not isolation: `login()` and the scrapers share a class, and an author can still store what they
are given.

**Playwright can leak passwords through errors.** A failed `fill()` can include the filled value in its message. An
error thrown during login is therefore replaced with a `LoginFailedError` whose message has every credential value
removed. The original error is not attached.

## Use by AI assistants

The core is a plain library that knows nothing about AI. [Milestone 3] adds a separate MCP adapter on top, without
changes to API classes. Its main rules:

- **Read-only by default.** Tools that change something aren't offered unless the author allows it.
- **No secrets.** Credentials, codes and cookies never appear in a tool's input, result or error.
- **Website text isn't trusted.** Pages can contain text written to trick an assistant. Results are labeled as website
  content, which reduces the risk but doesn't remove it.
- **People stay in charge of signing in.** The assistant may pass on "approve this on your phone". One-time codes and
  handover links never go through it.
- **Results leave the computer.** They go to the company that runs the assistant. Encryption at rest doesn't cover that.

Decided while building it:

- **A call told "approval needed" is abandoned.** Only the login continues. Otherwise the approval would also send the
  first change, and the assistant's second try would send it again.
- **A call waits up to 5 seconds** for an approval that was already asked for when it arrived.
- **`serveMcp()` needs `mcpPrompts()`.** `terminalPrompts()` would read the protocol's own input.
- **A custom approval message from `login()` isn't passed on**, because it may hold page text. A site that shows a
  number to pick on the phone therefore doesn't work through an assistant yet.
- **A change whose result can't be returned** says that the change was made.
- **`serveMcp()` sends everything else** written to standard output to standard error.

**Check each site's terms.** Paying for access doesn't always include automated or AI use. That decision belongs to the
person using the API, and each API project should say in its README what is known about its site.

## Data at rest

**Rule: all Playwright data that the framework saves is encrypted with a generated key kept in the keyring.** This
covers sessions, traces, screenshots and any later kind of saved data. There is no plaintext option or fallback.

- **Key:** 32 bytes from `crypto.randomBytes`, one per site and account, created on first use. It exists on disk only in
  Credential Manager.
- **Encryption:** AES-256-GCM from `node:crypto`, with a new random 12-byte nonce for every write.
- **Binding:** the format version, site, account and kind of data are authenticated as additional data. A file copied to
  another account, or renamed to another kind, fails to open.
- **Layout:** the four bytes `LPYG`, one version byte, the nonce, the 16-byte tag, then the encrypted content.
- **Writing:** encrypt in memory, write to a temporary file in the same folder, then rename. An interrupted write can't
  leave half a session.
- **Missing key, damaged file or failed check:** discard the session and log in again.
- **Keyring unavailable:** the call fails. Nothing is written.

Files are stored in `%LOCALAPPDATA%\lempuyang\<id>\`, where `<id>` is the first 32 hexadecimal characters of the SHA-256
of the JSON array `[site, account]`. Folder names therefore don't show account names. The session file is `session.bin`.

A cached result is one file, `<cacheDir>\<id>\<method>\<entry>.bin`, where `cacheDir` is `cache` in the folder above
unless `createApi()` is given another. `<method>` is part of a hash of the method's name, and `<entry>` is an HMAC of the
entry's name with the account's key, so that neither can be guessed from outside. The content is what `v8.serialize`
makes of the result and the time it was stored, sealed like a session, with the entry name also authenticated.
`invalidate()` deletes only this account's folder. `credentials delete` removes the default folder; files in another
`cacheDir` stay behind, unreadable.

### Only the target site's session is saved

Playwright's saved state covers *every* site in the browser. After a login through another service, such as a company
account, it would include the user's whole session with that service. Before saving, the framework keeps only:

- cookies that a browser would send to the host in `baseURL`, or to a host in `sessionHosts`;
- local storage and IndexedDB for those hosts.

Everything else is dropped. The working context is created from the reduced session, so an author notices at once if a
host is missing from `sessionHosts`. The cost is that a login through another service starts from the beginning each
time, and may ask for the password and phone approval again.

### Why saved state and not a browser profile

Sessions use Playwright's [`storageState`] with `indexedDB: true`. The alternative was a persistent browser profile.

- A profile can lose cookies with no expiry date when the browser closes. Legacy sites commonly use exactly those for
  login.
- A profile can be used by only one browser at a time.
- A profile is a folder of many files written by Chromium, which the framework couldn't encrypt.

The state is always handled as an object in memory. Playwright's `path` option is never used, because it writes
plaintext. Sessions are stored in files and not in the keyring because Credential Manager limits one secret to
[2,560 bytes].

### Known limits

- **Google sign-in doesn't work.** In a test, Google refused the browser that lempuyang uses, even in a visible window
  with a person typing. Phone handover isn't expected to help, because it controls the same kind of browser, though that
  hasn't been tested. A site needs its own password, or another login that doesn't go through Google.
- **The cache has no size limit,** and an entry nobody asks for again stays until it is invalidated.
- **Identical calls made at the same time each load the page.**
- **`invalidate()` doesn't reach another running program,** which may still store a result it was reading.
- **`sessionStorage` isn't saved.** Playwright doesn't include it. A site that keeps its login there will need a login
  for each run until support is added.
- **Chromium's temporary profile isn't encrypted by lempuyang.** While running, the browser writes to temporary
  folders under `%TEMP%`, which Playwright removes on close. A crash may leave them behind.
- **Traces are briefly readable on disk** while being recorded or viewed. See [milestone 6].
- **Other programs running as the same Windows user can read the keyring,** and so the files. Encryption protects copied
  files, backups and other users. It doesn't protect against malware in the user's own account.
- **A visible browser names itself differently.** It reports `Chrome` where the headless one reports
  `HeadlessChrome`, so a site that ties sessions to the user agent will refuse a session from a visible login. The
  framework doesn't change the user agent.
- **A code the site refuses counts as rejected credentials.** The password has already been sent, so a mistyped SMS
  code needs `authenticate()`.
- **A TOTP seed stored beside the password weakens two-factor login.** Anyone who gets the keyring gets both factors. It
  is optional for that reason.

- **A change that runs for long can be cut off when the assistant's program closes.** The server finishes running calls,
  but the program may kill it after a few seconds. The MCP SDK's own client waits about 2 seconds.
- **Read-only tools don't stop an assistant that can run commands.** In the milestone 3 demo, Claude Code was asked to
  change an invoice, found no tool for it, and then made the change with its own script, using the stored credentials.

## Errors

All extend `LempuyangError`.

| Error                                    | When                                                                                | What the framework does next                                                      |
|------------------------------------------|-------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------|
| `CredentialsMissingError`                | No keyring entry                                                                    | Names the `credentials set` command to run                                        |
| `LoginFailedError`, `reason: "rejected"` | Still signed out after submitting                                                   | Doesn't try again until `authenticate()` is called or a new `createApi()` is made |
| `LoginFailedError`, `reason: "error"`    | `login()` failed for another reason, such as a changed form                         | The next call may try again                                                       |
| `RateLimitedError`                       | The site asked for fewer requests                                                   | Has `retryAt` and `mayHavePartlyCompleted`. Doesn't contact the site before then. |
| `HumanActionRequiredError`               | A person is needed and couldn't be reached, declined, or didn't answer in time      | Doesn't try again until `authenticate()` is called                                |
| `AccountInUseError` (milestone 5)        | Another process is using this account's browser session                             | Says to use the host process                                                      |
| `SessionExpiredError`                    | Signed out during a call that can't be repeated, or signed out again after a repeat | Has `mayHavePartlyCompleted`                                                      |

A rejected login is never retried automatically, because repeated attempts can lock an account. Milestone 5 extends that
protection across processes. If the framework can't tell a slow login from a rejected one, it treats it as rejected.

### When a human is needed

| The site wants                   | What the user does                                            | Milestone |
|----------------------------------|---------------------------------------------------------------|-----------|
| Username and password            | Nothing                                                       | 1         |
| A code from an authenticator app | Nothing. Lempuyang creates it from the stored seed.           | 2         |
| Approval on a phone              | Approves it. The program shows a text message meanwhile.      | 2         |
| A code by SMS or email           | Types it into the program. Not possible through an assistant. | 2         |
| A CAPTCHA or other challenge     | Completes it from a phone or any other browser                | 5         |

`login()` reaches the user through `this.human` and never assumes that a window can open. Each program decides how to
show the request: a terminal prints text, and a desktop tool shows its own dialog. If a program provides no `prompts`,
or not the kind needed, the call ends with `HumanActionRequiredError`.

**One request per login.** A login attempt causes at most one phone approval. If it is declined or missed, lempuyang
doesn't ask again until `authenticate()` is called.

**Challenges.** Until milestone 5, `authenticate({ headed: true })` opens a visible browser as a fallback for
development. Codes are then typed into that window, so `prompts.askForCode` isn't used. From milestone 5, the user gets a link to a protected page that shows the headless browser live and passes
on taps and typing. The session is created where it is used, so no cookies have to move.

Lempuyang contains no CAPTCHA solving, fingerprint disguise or other means of avoiding detection.

## Reference implementation

A separate project in a sibling folder uses lempuyang on a real website: an unnamed legacy site with username and
password login. See [milestone 4].

It uses only lempuyang's public interface. If it needs something private, the framework is missing a feature.

**The reference project isn't published.** Lempuyang is meant to be shared, but a ready-made scraper for a real site
could be used in ways that burden that site. The demo site is the public example.

Everything specific to that site is kept out of this repository, in `.ignore/reference-site/`, which Git ignores.
Nothing committed here may name the site or contain data from a real account.

A real site may not permit automation, and may restrict accounts that use it. The project must:

- state the site's position prominently in its own README;
- only read, with slower pacing than the default and a small `limit`;
- stop at any challenge and ask for a human;
- be for personal use, not bulk collection;
- never contact the live site in automated tests.

The reference project shows how the framework meets a real site. It isn't the proof that automatic login works. That is
what the demo site is for.

## Demo site

`examples/demo-site/` is a small fake legacy invoice site that runs on localhost. It has a login form, server-side
sessions in a cookie with no expiry date, an invoice table and an edit form. Test controls can expire sessions, count
logins and updates, and end a session just after accepting an update. TOTP, codes by message, phone approval and a
challenge page were added in milestone 2.

It makes automatic login demonstrable and testable without anyone's real account.

## Checked in milestone 1

Each was tried on Windows 11 with the versions pinned in `mise.toml` and `package-lock.json`.

- **Decorators.** `tsc` compiles standard decorators to code that Node runs. Vitest runs the compiled output.
- **Tools.** `mise install` installs both `dc` programs from the links above, and `dc lint` finds the delegate.
- **Keyring.** Set, get, list and delete work, and listing one service doesn't return another's entries. One entry holds
  at most 1,280 UTF-16 code units.
- **Sessions.** `storageState()` keeps a cookie with no expiry date, and a new context accepts it. Calling it sends no
  request to the site and opens no page that the context reports.
- **Browser build.** `channel: "chromium"` runs the full browser headlessly, and `install --no-shell` skips the other.
- **Pacing.** A CDP `Fetch` pattern for documents pauses main-frame loads, including clicks, form posts and
  cross-origin navigation, and leaves the cache on. Redirect hops carry `redirectedRequestId`, and iframes have their
  own `frameId`.
- **New pages.** A page that the framework didn't open, such as a popup, can't be paused on its first load. That load
  isn't delayed; it is reported to the pacer from the context's `request` event, so that the next load is spaced after
  it.
- **Temporary files.** Playwright writes a `playwright-artifacts-*` and a `playwright_chromiumdev_profile-*` folder
  under `%TEMP%`, and removes both when the browser closes.
- **Error text.** A `fill()` that fails on a field that exists, such as a disabled one, includes the value in its
  message. A missing field doesn't.

## Checked in milestone 2

| Risk | Found | Consequence |
|---|---|---|
| `otplib` 13 | Version 13.6.0 accepts a given time, but brings several `@otplib` packages and by default refuses seeds under 16 bytes. Many sites issue 10-byte seeds | TOTP is written with `node:crypto` |
| Visible session used headlessly | The same build reports `Chrome/161` when visible and `HeadlessChrome/161` when headless | A known limit. The demo site accepts it |
| Seed, username and password in one keyring entry | Not always: an entry holds 1,280 UTF-16 units | The parsed seed is stored, not the link, and `set` refuses what is too long |

## Checked in milestone 3

Each was tried on Windows 11, before or while building.

| Risk | Found | Consequence |
|---|---|---|
| Claude Code and SDK 2 | Claude Code 2.1.355 connects with the 2026-07-28 protocol and calls a tool. `serveStdio()` also serves 2025 clients by default | `serveStdio()` is used, and both protocols are tested |
| Claude Desktop and SDK 2 | Not tested. The 2025 fallback should cover it | Still to be checked by hand |
| `describeTools()` types | A mapped type over the Zod schemas infers the input of `call`. A wrong argument, a wrong method and a missing `effect` don't compile | No code generation is needed |
| Errors thrown by a tool | The SDK sends the error's message to the assistant | The adapter catches everything |
| Invalid input | The SDK refuses it before the handler and doesn't quote the value | Input checks are left to the SDK |
| Closing | Input ending closes the transport, but running handlers finish | A long change can still be cut off: a known limit |
| Server killed hard | Its Chromium processes were gone within 4 seconds | No cleanup code for this |

## Project layout

```text
lempuyang/
  mise.toml            tools and tasks
  package.json         one ESM package, @mhvelplund/lempuyang, with a "lempuyang" command
  src/                 framework
  src/cli/             command line
  src/platform/        code that depends on the operating system
  src/mcp/             MCP adapter, a separate entry point (milestone 3)
  src/host/            host process and phone handover (milestones 5 and 7)
  test/                unit and browser tests
  examples/demo-site/  fake site and its sample API
  docs/

<reference project>/   separate project, own mise.toml, LICENSE and tests
```

- **License:** MIT for both.
- **Language:** TypeScript, compiled with `tsc`. Node can't run decorator syntax directly, so examples are compiled too.
- **Tests:** Vitest. Browser tests use the demo site.
- **Playwright** is a peer dependency, so the author's project controls its version.
- **The reference project** uses `"@mhvelplund/lempuyang": "file:../lempuyang"` until the framework is published.

### Tools

All command-line tools come from `mise.toml`: Node, `dc` and its TypeScript delegate. npm comes with Node. mise itself
is the only thing installed by hand.

```toml
[tools]
node = "26.15.1"

[tools."http:dc"]
version = "1.5.0"
url = "https://github.com/mhvelplund/directors-comment/releases/download/v1.5.0/dc-x86_64-pc-windows-msvc.exe"
checksum = "sha256:ef486df5006f2b7b8be2c512b8cd6dfe622b17452f5555675ee224a933ead67f"
bin = "dc"

[tools."http:dc-typescript"]
version = "1.5.0"
url = "https://github.com/mhvelplund/directors-comment/releases/download/v1.5.0/dc-typescript-x86_64-pc-windows-msvc.exe"
checksum = "sha256:36bb96a47dce2266426c900fa9855453c43370edacee568cbfb958802b1a6d67"
bin = "dc-typescript"
```

`dc` finds the delegate on `PATH` under the name `dc-typescript`.

### Director's commentary

Code comments stay short. The reasoning behind a decision goes into a
[director's comment]: an anchor in the source and its text in the
repository's root `.dc.yaml`.

- Record a decision when a reviewer would ask "why not do it another way?", or when a later edit could easily break it.
  Don't annotate every function.
- State facts as facts and guesses as guesses.
- Only TypeScript files carry anchors, because only that delegate is installed.
- `dc lint` must pass before a milestone is finished.

Decisions in this document that must have a comment where they are implemented: the `then` rule in the proxy, the check
before unsafe methods, the check after successful methods, the separate login context, generations, error redaction,
additional data in encryption, how page loads are paced, dropping other sites' login data, and not using Playwright's
`path` option.

<!-- Links -->
[`@napi-rs/keyring`]: https://www.npmjs.com/package/@napi-rs/keyring
[`storageState`]: https://playwright.dev/docs/auth
[2,560 bytes]: https://docs.rs/crate/keyring/latest/source/src/windows.rs
[director's comment]: https://github.com/mhvelplund/directors-comment/
[HTTPS traffic]: https://playwright.dev/docs/network
[milestone 1]: milestones/01-mvp.md
[Milestone 3]: milestones/03-mcp-adapter.md
[milestone 4]: milestones/04-reference-implementation.md
[milestone 6]: milestones/06-diagnostics.md
[milestones]: milestones/README.md
[Pura Lempuyang Luhur]: https://en.wikipedia.org/wiki/Pura_Lempuyang_Luhur