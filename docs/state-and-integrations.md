# State, side effects and integrations

[Index](index.md)

There is no database and no queue. State lives in the system keyring or the vault, in encrypted files, and in memory.

| Integration                | Through                                       | What goes there                                                                     |
|----------------------------|-----------------------------------------------|-------------------------------------------------------------------------------------|
| Target site                | Chromium                                      | Page loads and whatever the pages request. The framework contacts no other service. |
| System keyring             | `@napi-rs/keyring`, `src/platform/keyring.ts` | Credentials and one key per account. Credential Manager or the Secret Service       |
| Vault (Linux)              | `src/store/vault.ts`                          | The same, where a vault exists                                                      |
| Local files                | `node:fs`                                     | Encrypted sessions and cached results                                               |
| AI assistant               | MCP over stdin and stdout                     | Tool results, which leave the computer                                              |
| Terminal                   | `stderr` and `stdin`                          | Prompts and process warnings                                                        |

## Keyring entries

Service `lempuyang` (`src/store/account.ts`). The vault stores the same names.

| Name                           | Content                                                           |
|--------------------------------|-------------------------------------------------------------------|
| `credentials:<site>:<account>` | JSON with `username`, `password` and an optional parsed TOTP seed |
| `key:<site>:<account>`         | A random 32-byte key, base64                                      |

`<site>` and `<account>` are lower-cased and passed through `encodeURIComponent`. An entry holds at most 1,280 UTF-16
code units `[UNVERIFIED]`, and `credentials set` refuses longer credentials. If the keyring is unavailable, the call
fails and nothing is written. On Linux the entries are pinned to the Secret Service, so there is no silent fallback to
the kernel keyring, which forgets everything at reboot.

## Vault

```text
<data folder>/vault/header.bin    "LPYV", version 1, 16-byte salt, sealed empty verifier
<data folder>/vault/<hmac>.bin    one per secret: sealed JSON { name, value }
<runtime folder>/vault.key        the derived key, while unlocked
```

- **Key:** scrypt of the NFC-normalized passphrase, N=2^17, r=8, p=1. The version byte fixes these values.
- **Files** use the sealed format below. The additional data is `[version, "vault", file name]`, or `header:<salt>`.
- **File names** are an HMAC of the secret's name, so no lock is needed and no name shows.
- **Runtime folder:** `$XDG_RUNTIME_DIR/lempuyang`, else `/run/user/<uid>/lempuyang`. `create` and `unlock` refuse one
  that isn't on tmpfs.
- **Locked** means no key, or a key that doesn't fit the header: `SecretsLockedError`. An entry that doesn't open is an
  error, never "no credentials".

## Data at rest

**Everything the framework saves from Playwright is encrypted. There is no plaintext option.** Playwright's
`storageState` `path` option is never used.

```text
<data folder>/<id>/                                   <id> = first 32 hex of SHA-256 of [site, account]
  session.bin
  cache/<id>/<method hash>/<entry>.bin                or under cacheDir/<id>/
```

The data folder is `%LOCALAPPDATA%\lempuyang` on Windows, and `$XDG_DATA_HOME/lempuyang` on Linux (default
`~/.local/share/lempuyang`; a relative `XDG_DATA_HOME` is ignored). Files are created for the user alone (folders `0700`,
files `0600`), which Windows ignores.

Folder and file names don't show account names, methods or arguments.

**File format** (`src/store/sealed-file.ts`): `LPYG`, one version byte, a 12-byte nonce (new for every write), a 16-byte
tag, then AES-256-GCM content. The additional data is `[version, site, account, kind]`, plus the entry name for cache
files, so a file moved to another account, kind or entry doesn't open.

**Writes** go to a temporary file in the same folder, then rename, retrying up to five times when Windows reports the
file busy.

**A missing key, damaged file or failed check** discards the data: a session is replaced by a new login, a cache entry
is a miss.

### Session

`src/site-state.ts:keepSiteState` runs before saving and before creating a working context after a login. It keeps:

- cookies a browser would send to the `baseURL` host or a `sessionHosts` entry;
- local storage and IndexedDB of exactly those hosts.

So a missing `sessionHosts` entry shows up at once, not after a restart. The cost: a login through another service
starts from the beginning each time.

| Event                                                  | Effect on the saved session                 |
|--------------------------------------------------------|---------------------------------------------|
| Successful login                                       | Written                                     |
| Successful call that is still signed in                | Written again (`SessionManager.save`)       |
| `credentials set` with a changed username              | Session file and key deleted                |
| `credentials delete`                                   | Both entries and the account folder deleted |
| Key in the keyring no longer matches the one in memory | Not written                                 |

Saving is queued, and a failure only emits a process warning with the error code.

`sessionStorage` isn't saved, because Playwright's saved state leaves it out `[UNVERIFIED]`.

### Result cache

`src/store/result-cache.ts:ResultCache`, used by `src/create-api.ts`.

- **Key:** method name, `version` (default 1), `baseURL` string and canonical arguments, then HMAC'd with the account
  key. The implementation class is **not** part of it.
- **Value:** `v8.serialize` of the result and the time, so `Date` and `Map` survive and class instances become plain
  objects.
- **A hit** touches no browser, credentials or pacing, and works during a back-off or after a rejected login. It does
  read the key from the keyring.
- **Stored** only after a call that passed `isLoggedOut()`, not `null` or `undefined`, only if nothing was invalidated
  meanwhile, and only while the producing session's key is still the stored one. A failed write emits a warning and the
  result is still returned.
- **Expiry:** `maxAgeMs` is checked on read, which deletes the old file. Without it, entries live until `invalidate()`.
- **`invalidate()`** removes all, one method's, or one entry, for this account only.
- **No size limit.** Entries nobody asks for stay.
- **Left behind:** after a username change old entries remain but can't be decrypted; files in a custom `cacheDir` also
  survive `credentials delete`.

## In memory only

Remembered refusals, the last TOTP step, back-off time and page spacing are all lost on restart. A restart loop could
therefore resubmit a bad password or send a new phone request each time.

## Network behavior

See [pacing](control-flow.md#pacing). The browser is plain Chromium: the framework doesn't change the user agent or
`navigator.webdriver`.

## Command line

```text
lempuyang credentials set <site> [--account <name>]
lempuyang credentials list
lempuyang credentials delete <site> [--account <name>]
lempuyang vault create
lempuyang vault unlock
lempuyang vault lock
```

In a clone, run it as `node dist/cli/main.js …`.

- Secrets are typed at a hidden prompt, never passed as arguments. A terminal is required.
- `set` asks for a TOTP seed (Base32 or `otpauth://` link). With an unchanged username, Enter keeps the stored seed and
  `-` removes it.
- `list` prints names only.
- `vault create` asks for a passphrase twice and requires 12 characters. `create` and `unlock` warn when the user
  doesn't linger. On Windows the `vault` commands say that there is no vault and exit with `1`.
- Exit codes: `0` done, `1` failed, `2` usage.

## MCP surface

`src/mcp/server.ts:ToolHost`, served by `src/mcp/serve.ts:serveMcp`.

| Aspect                          | Behavior                                                                                                     |
|---------------------------------|--------------------------------------------------------------------------------------------------------------|
| Transport                       | stdin and stdout. Other writes to `process.stdout` are sent to `stderr` while serving.                       |
| Required                        | The API was made with `prompts: mcpPrompts()`                                                                |
| Tools offered                   | `effect: "reads"` always; anything else only with `allowChanges: true`                                       |
| Built-in tool                   | `sign_in`, a reserved name                                                                                   |
| Success                         | A note that the data comes from a website, then the value as JSON, as text blocks. `undefined` gives `Done.` |
| Size                            | Over `maxResultChars` (default 40,000) is an error, never a cut result                                       |
| Failure                         | A fixed sentence from `src/mcp/answers.ts`. The real error, with stack, goes to `stderr`.                    |
| Changes                         | A failed or unreturnable change says it was, or may have been, made                                          |
| Approval message from `login()` | Logged, not passed to the assistant                                                                          |
| Codes                           | Never requested through the assistant                                                                        |
| Stop                            | On end of input: abandon waiting calls, refuse approvals, finish running calls, close the browser            |

The website note reduces the risk that page text steers the assistant; it doesn't remove it. No tool can read or change
credentials, but the assistant's other tools are outside Lempuyang's control.

Connecting Claude Code and Claude Desktop is described in the
[README](../README.md#connecting-claude-code-and-claude-desktop).

## Environment variables

| Variable       | Read by                                   | Use                               |
|----------------|-------------------------------------------|-----------------------------------|
| `LOCALAPPDATA` | `src/platform/windows.ts:windowsPlatform` | Data folder. Missing is an error. |
| `XDG_DATA_HOME`   | `src/platform/linux.ts:linuxDataRoot`  | Data folder, if absolute          |
| `XDG_RUNTIME_DIR` | `src/platform/linux.ts`                | Where the unlocked key is kept    |

Playwright and Chromium may read their own `[UNVERIFIED]`.

## Process warnings

| Message starts with                                     | Meaning                                                 |
|---------------------------------------------------------|---------------------------------------------------------|
| `lempuyang couldn't save the session`                   | The call succeeded; the next process may need to log in |
| `lempuyang couldn't cache a result`                     | The result was returned but not stored                  |
| `lempuyang: login() failed, so finish it in the window` | Visible login only, with secrets removed                |

## Errors

All extend `LempuyangError` (`src/errors.ts`).

| Error                      | Fields                                      | When                                                                                 | What happens next                                                      |
|----------------------------|---------------------------------------------|--------------------------------------------------------------------------------------|------------------------------------------------------------------------|
| `SecretsLockedError`       |                                             | The vault is locked                                                                  | The next call after `vault unlock` works                               |
| `CredentialsMissingError`  |                                             | No keyring entry                                                                     | Message names the `credentials set` command                            |
| `LoginFailedError`         | `reason: "rejected"`                        | Still signed out after submitting                                                    | Remembered until `authenticate()` or a new `createApi()`               |
| `LoginFailedError`         | `reason: "error"`                           | `login()` failed otherwise, such as a changed form or unreachable site               | The next call tries again                                              |
| `HumanActionRequiredError` | `need: "approval" \| "code" \| "challenge"` | Nobody could be reached, or they declined or didn't answer                           | From a login: remembered until `authenticate()` or a new `createApi()` |
| `ManualSignInError`        | `command`, `need: "challenge"`              | A login without a window is needed and `manualSignIn` is set                         | Not remembered. A saved session is used when there is one              |
| `SessionExpiredError`      | `mayHavePartlyCompleted`                    | Signed out during an unsafe method, or again after a repeat                          | Next call logs in                                                      |
| `RateLimitedError`         | `retryAt`, `mayHavePartlyCompleted`         | The site asked for fewer requests                                                    | No contact before `retryAt`                                            |
| `LempuyangError`           |                                             | Bad options or author rules, closed API, keyring unavailable, unreadable credentials |                                                                        |

A scraper's own errors, and Playwright errors outside login, pass through unchanged.
