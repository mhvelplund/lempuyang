# Linux support and a live end-to-end test: implementation plan

> **For agentic workers:** use `superpowers:executing-plans` (or `superpowers:subagent-driven-development` if the user
> asks for subagents), `superpowers:test-driven-development`, and `directors-commentary` wherever a step says "dc".
> Never use a bigger model than the session's, including for reviewers.

## Context

Lempuyang only runs on Windows 11: `defaultPlatform()` throws elsewhere. The first release should also run on Linux,
both on desktops and on unattended servers. Until now nothing has tested the whole package against a site it doesn't
control, so the release also gets an end-to-end test against <https://web-scraping.dev/>, a public practice site made
for scrapers.

Everything ships as **one PR from one branch** (no worktree). `package.json` goes to 0.1.0 before the push. The user
merges it and makes the GitHub release.

**Decided by the user**

| Question             | Answer                                                                                     |
|----------------------|--------------------------------------------------------------------------------------------|
| Which Linux machines | Desktops **and** unattended servers                                                        |
| Server secrets       | **Passphrase only**: typed once after each reboot. No TPM support, no key file on the disk |
| CI                   | GitHub Actions on Ubuntu and Windows, for every PR                                         |
| Live test            | Separate command, `mise run test-e2e`, not part of `mise run test`                         |

**Outcome**

- Desktop Linux: secrets are in the Secret Service (GNOME Keyring, KWallet, KeePassXC). No setup.
- Server: `lempuyang vault create` once, then `lempuyang vault unlock` after each reboot. A program that was started
  while the vault is locked fails with a clear error, and works on its next call after the unlock, without a restart.

## Design

**Choosing the store on Linux.** If a vault exists, use it. Otherwise use the Secret Service. Decide on every operation,
so that a running program notices a new vault. Never fall back silently: `@napi-rs/keyring` otherwise uses the kernel
keyring, which forgets everything on reboot, so entries are pinned with `{ linux: { store: "secret-service" } }`.

**The vault** is encrypted files in the data folder:

```text
$XDG_DATA_HOME/lempuyang/          default ~/.local/share/lempuyang; a relative XDG_DATA_HOME is ignored
  <id>/session.bin ...             as on Windows
  vault/header.bin                 "LPYV", version byte 1, 16-byte salt, then a sealed empty verifier
  vault/<hmac>.bin                 one per secret: sealed JSON { name, value }
/run/user/<uid>/lempuyang/vault.key    the derived key, in memory only, gone after a reboot
```

- Key: `crypto.scrypt` of the NFC-normalized passphrase, 32 bytes, N=2^17, r=8, p=1, `maxmem` 256 MiB. The version byte
  fixes these values, so a changed file can't ask for others.
- Reuse `seal`, `open` and `writeAtomic` (`src/store/sealed-file.ts`). Add `{ kind: "vault"; entry: string }` to
  `Binding`. `entry` is the file name, and for the header it is `header:<salt hex>`. **The array for `session` and
  `cache` must stay byte-for-byte the same**, or saved sessions become unreadable.
- File names are HMAC-SHA256 of the secret's name, as in the `cache-entry-names` comment. One file per secret means that
  two programs writing different secrets can't lose each other's change, so no lock is needed.
- Each operation reads the runtime key and checks it against the header first. A stale key counts as locked, not as "no
  credentials". An entry that exists but doesn't open is an error, never `null`.
- The runtime folder is `$XDG_RUNTIME_DIR`, else `/run/user/<uid>`. `create` and `unlock` refuse it unless `statfs`
  says tmpfs (type `0x01021994`), because otherwise the key would land on the disk.
- Linux deletes that folder at logout unless lingering is on. `create` and `unlock` print a warning with
  `loginctl enable-linger` when `/var/lib/systemd/linger/<user>` is missing.

**Not in this PR:** TPM, changing the passphrase, macOS, a lock between processes, the milestone 7 host process, tokens
and SSH, npm publishing (`private: true` stays).

**Known limits to document:** memory can be swapped to disk, so a server should have encrypted swap or none. An unlocked
vault can be read by other programs of the same user. A forgotten passphrase can't be recovered: delete the `vault`
folder and enter the credentials again. `dc` has no Linux ARM build, so contributors need x86-64; users don't.

## Global constraints

- `mise run build`, `test` and `lint` pass at each commit. Tests run compiled, so build first.
- Pin exact versions. Add no npm dependency.
- One-line source comments; the reasoning goes in the root `.dc.yaml`.
- Never print a secret, including in a failed assertion: compare secrets as booleans (`expect(a === b).toBe(true)`).
- No browser disguise or detection avoidance.
- `mise run test` contacts no real site. The live test is the one exception, and only for web-scraping.dev.

## Review focus

1. Locked vault: the call fails with `SecretsLockedError`, submits nothing, and the same API object works after unlock.
2. No Secret Service and no vault: a clear error naming `lempuyang vault create`, and nothing stored anywhere.
3. A wrong passphrase, or a truncated or altered vault file, is never reported as "no credentials".
4. Sessions saved by the previous version on Windows still open.
5. Two programs each write a different secret at the same time: both are kept.

---

## Task 1: Branch, tools and the plan

**Files:** `mise.toml`, `.gitattributes` (new), `docs/superpowers/plans/2026-12-23-linux-and-e2e.md` (copy of this plan)

- [ ] `git switch -c feat/linux-support` from an up-to-date `main`, and copy this plan into the repository.
- [ ] In `mise.toml`, move `url` and `checksum` of both `dc` tools into per-platform tables, keeping the Windows values:

  ```toml
  [tools."http:dc"]
  version = "1.5.0"
  bin = "dc"

  [tools."http:dc".platforms]
  windows-x64 = { url = "…/v1.5.0/dc-x86_64-pc-windows-msvc.exe", checksum = "sha256:ef486df5…" }
  linux-x64 = { url = "…/v1.5.0/dc-x86_64-unknown-linux-musl", checksum = "sha256:783a093bdebf2ec91369eecab39277d54e3537ca82b9772e0e58168bdb21f176" }
  ```

  The delegate is `dc-typescript-x86_64-unknown-linux-musl`, checksum
  `sha256:73a8b633b7018526b021fa9f722a757cb992461a6e25873322ba713e9958705a`.
- [ ] `.gitattributes`: `*.sh text eol=lf`.
- [ ] On Windows, `mise install`, `mise run build` and `mise run lint` pass. Commit.

**Linux checkout for the rest of the work.** The user's WSL has Ubuntu 24.04 with mise, systemd and Chromium's
libraries. Use a separate clone inside WSL, because `node_modules` holds native files for one system:
`git clone /mnt/c/Users/mandr/Documents/Projects/lempuyang ~/projects/lempuyang` (check that the folder is free), then
`git pull` after each commit. Send WSL scripts over stdin (`… | wsl.exe -d Ubuntu -- bash -l`): variables in a
command-line argument get lost. `gnome-keyring` is missing there and `sudo` needs a password, so **ask the user** to run
`sudo apt install gnome-keyring`.

## Task 2: Linux platform with the Secret Service

**Files**
- Create `src/platform/keyring.ts`, `src/platform/linux.ts`, `scripts/with-secret-service.sh`, `test/platform.test.ts`
- Modify `src/platform/windows.ts`, `src/platform/index.ts`, `src/cli/credentials.ts`, `src/store/sealed-file.ts`,
  `test/keyring.test.ts`

**Interfaces**

```ts
// keyring.ts: WindowsKeyring moved and renamed
export class Keyring implements SecretStore {
  constructor(service: string, unavailable: string);   // the start of the error message
}
// linux.ts
export function linuxDataRoot(env: NodeJS.ProcessEnv, home: string): string;
export function linuxPlatform(service: string): Platform;
```

- [ ] Tests in `platform.test.ts`: `linuxDataRoot` with an absolute, missing, empty and relative `XDG_DATA_HOME`. The
  relative one gives `/home/ann/.local/share/lempuyang`. Use `path.posix` so that it passes on Windows.
- [ ] `Keyring` passes `{ linux: { store: "secret-service" } }` to every `AsyncEntry` (ignored on Windows).
  `findCredentialsAsync` only ever uses the Secret Service. Windows keeps its present message. The Linux one says that
  no Secret Service is available, and that on a server `lempuyang vault create` makes a store that needs none.
- [ ] `defaultPlatform()`: `win32`, `linux`, otherwise throw
  `lempuyang supports only Windows 11 and Linux, not "<platform>".`
- [ ] `credentials.ts`: keep the 1,280 limit everywhere, so that credentials work on both systems. The message becomes
  `These credentials are too long for the keyring.`
- [ ] `writeAtomic`: `mkdir` with mode `0o700` and `writeFile` with `0o600`. Test the modes with
  `test.skipIf(process.platform === "win32")`.
- [ ] `keyring.test.ts`: use `Keyring`, name the group "system keyring". It must fail, not skip, without a Secret Service.
- [ ] `scripts/with-secret-service.sh` runs a command with a throwaway keyring. Set `XDG_DATA_HOME` for the daemon only:
  mise and lempuyang read it too, and without it the script would touch the developer's real keyring.

  ```bash
  #!/usr/bin/env bash
  # Usage: dbus-run-session -- scripts/with-secret-service.sh <command...>
  set -euo pipefail
  folder=$(mktemp -d)
  trap 'rm -rf "$folder"' EXIT
  printf 'test\n' | XDG_DATA_HOME="$folder" gnome-keyring-daemon --unlock --components=secrets >/dev/null
  "$@"
  ```

  This is the least certain step. Try it first in WSL. If the default collection stays locked, fix the script, not the
  store.
- [ ] dc `secret-service-only` on the pinned option: why there is no silent fallback. Update `fold-case`: the Secret
  Service does tell case apart, so folding keeps both systems alike.
- [ ] In WSL, `dbus-run-session -- scripts/with-secret-service.sh npx vitest run build/test/keyring.test.js` passes.
  Without the script it fails with the new message. Commit.

## Task 3: The existing tests on Linux

**Files:** `test/mcp-stdio.test.ts`, `test/visible-login.test.ts`, `examples/demo-site/demo-mcp-setup.ts`,
`test/demo-mcp.test.ts`

- [ ] `mcp-stdio.test.ts:browsers()` calls `powershell.exe`. On Linux, count `/proc/<pid>/cmdline` files that contain
  the marker and whose program name starts with `chrom`. Ignore processes that vanish while reading. Keep the assertion
  that the count is above 0 while the server runs, which proves that the search works.
- [ ] The `authenticate({ headed: true })` group in `visible-login.test.ts` opens real windows. Skip it only on Linux
  without `DISPLAY`. CI must not skip it.
- [ ] `demo-mcp-setup.ts`: `setupText(node, script, platform = process.platform)` names Claude Desktop's settings file
  for each system. Look up the Linux path in the official documentation. If there is none, leave out the Claude Desktop
  part on Linux.
- [ ] Run the full `build`, `test` and `lint` in WSL and fix what else fails. `visible-login` is known to fail
  sometimes (`docs/index.md`, question 4): rerun before blaming Linux, and report it rather than adding retries. Commit.

## Task 4: The vault

**Files:** create `src/store/vault.ts` and `test/vault.test.ts`; modify `src/store/sealed-file.ts`, `src/errors.ts`,
`src/index.ts`, `src/mcp/answers.ts`, `test/mcp-tools.test.ts`

**Interfaces**

```ts
export class SecretsLockedError extends LempuyangError {}   // errors.ts, exported from index.ts
// message: The secrets on this computer are locked. Run: lempuyang vault unlock

export interface RuntimeFolder {
  path: string;
  /** Throws if a key must not be written here. */
  check(): Promise<void>;
}
export class Vault implements SecretStore {
  constructor(dataRoot: string, runtime: RuntimeFolder);
  exists(): Promise<boolean>;                    // only ENOENT means false
  create(passphrase: string): Promise<void>;     // also unlocks; throws if one exists
  unlock(passphrase: string): Promise<boolean>;  // false: wrong passphrase
  lock(): Promise<void>;
  // get, set, delete and list as in SecretStore
}
```

The class has no Linux-only code, so its tests run on both systems with temporary folders.

- [ ] Tests, using a real `Vault`:
  - create, set, get, list and delete behave as in `keyring.test.ts`, including `delete` returning `false` the second time
  - a second `Vault` on the same folders reads the first one's entries (another process)
  - after `lock()`, and after the runtime folder is deleted (a reboot), all four operations throw `SecretsLockedError`
  - `unlock` with a wrong passphrase returns `false` and leaves it locked; the right one restores every entry
  - a passphrase typed as `é` in one code point unlocks a vault made with the two-code-point form
  - `create` on an existing vault throws and changes no file
  - a failing `runtime.check()` makes `create` throw before it writes anything
  - a runtime key from an older vault counts as locked
  - an altered or truncated entry, or one renamed to another's file name, makes `get` throw something other than
    `SecretsLockedError`
  - two `Vault` objects setting different names in parallel keep both
  - no file under the data folder contains a name, a value, the passphrase or the key
- [ ] Test through `createApiWith` and `demoSetup`, with the vault as `platform.secrets`: with the vault locked,
  `getInvoices()` rejects with `SecretsLockedError` and the site saw no page load. After `unlock`, the **same** object
  lists 3 invoices. `SessionManager.prepare()` reads the key first and doesn't remember this failure, so no change to
  `session.ts` should be needed.
- [ ] A fixed-bytes test that `open()` still reads a `session` file sealed before this change. Make the bytes from the
  current code, with a made-up key, before editing `Binding`.
- [ ] Implement as in Design. In `answers.ts`, `SecretsLockedError` becomes: `The stored credentials on this computer are
  locked. Ask the user to run this in a terminal: \`lempuyang vault unlock\`. Never ask for the passphrase. Then call the
  tool again.` Test it in `mcp-tools.test.ts`.
- [ ] dc: `vault-file-per-secret`, `vault-key-in-memory` (why tmpfs, why not the kernel keyring, whose persistent keys
  expire, and why no key file on disk), `vault-stale-key-is-locked`. Extend `binding`. Commit.

## Task 5: `lempuyang vault` commands

**Files:** create `src/cli/vault.ts`; modify `src/cli/main.ts`, `src/platform/index.ts`, `src/platform/linux.ts`,
`test/cli.test.ts`, `test/platform.test.ts`

```text
lempuyang vault create      asks "Passphrase" and "Repeat the passphrase", both hidden
lempuyang vault unlock      asks "Passphrase", hidden
lempuyang vault lock
```

- `Platform` gets `vault?: Vault` and `vaultNotice?(): Promise<string | null>` (the lingering warning). Only
  `linuxPlatform` sets them. Without a vault, the commands print `This computer's own keyring is used, so there is no
  vault.` and return 1.
- `linuxPlatform().secrets` sends each operation to the vault if `await vault.exists()`, else to `Keyring`.

- [ ] CLI tests with `scripted()` and a `Vault` in temporary folders:
  - `create` stores and unlocks; then `credentials set`, `list` and `delete` work
  - passphrases that differ, or are shorter than 12 characters, return 1 and create nothing
  - `create` twice returns 1, and `unlock` with a wrong passphrase returns 1 with `Wrong passphrase.`
  - `unlock` without a vault returns 1 and names `vault create`
  - extra arguments or `--account` print the usage and return 2; the usage lists the new commands
  - the passphrase is never in the output; the notice is printed after `create` and `unlock`
- [ ] Linux-only tests in `platform.test.ts` with `XDG_DATA_HOME` in a temporary folder and `XDG_RUNTIME_DIR` in one
  under `/dev/shm`: `defaultPlatform()` uses the vault once it exists. With `XDG_RUNTIME_DIR` on a disk, `create` throws.
  A missing runtime folder gives an error that names `loginctl enable-linger`.
- [ ] `create` also prints that a forgotten passphrase can't be recovered, and that anything in the desktop's keyring is
  no longer used. Commit.

## Task 6: Scraper and end-to-end test for web-scraping.dev

**Files:** create `examples/web-scraping-dev/product-api.ts`, `test/e2e/web-scraping-dev.e2e.ts`,
`vitest.e2e.config.ts`; modify `mise.toml`

**What the site does** (checked 2026-12-23)

| Fact              | Detail                                                                                                                                                   |
|-------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------|
| Test account      | `user123` / `password`, published by the site itself                                                                                                     |
| Login             | `/login`, labels `Username` and `Password`, button `Submit`, sends to `/api/login`                                                                       |
| Accepted          | Redirects to `/login`, which then shows `Logged in as User123`. Sets session cookie `auth`                                                               |
| Refused           | 403 with JSON at `/api/login`. **The JSON repeats the password**, so never print the page                                                                |
| Signed in or out  | The menu on every page has `a.nav-link` ending in `/api/logout`, or one ending in `/login`                                                               |
| Unknown `auth`    | Treated as signed out                                                                                                                                    |
| `/products?page=` | `.row.product` with `h3 a` (link `/product/<id>`) and `.price`; `.paging-meta` says `page 1 of total 28 results in 6 pages`                              |
| `/product/<id>`   | `.product-title`, `.product-price` (`$9.99 `, not the list's price), `.product-description`, `tr.feature` with `.feature-label` and `.feature-value`     |
| Unknown product   | 404 without the menu                                                                                                                                     |
| Needs a login     | Only the signed-in version of `/login`. Products are public                                                                                              |
| robots.txt        | `Crawl-delay: 2`                                                                                                                                         |

**Interfaces**

```ts
export interface Product { id: number; name: string; price: number }
export interface ProductPage { page: number; pages: number; total: number; products: Product[] }
export interface ProductDetails extends Product { description: string; features: Record<string, string> }
export interface ProductApi {
  getAccountName(): Promise<string>;                     // "User123", from /login
  getProducts(page?: number): Promise<ProductPage>;      // default 1
  getProduct(id: number): Promise<ProductDetails | null>; // null when there is none
}
export class ProductApiImpl extends ApiBase implements ProductApi {}
export const productSite = {
  site: "web-scraping-dev", baseURL: "https://web-scraping.dev", startPath: "/login", minPageIntervalMs: 2000,
};
```

- All three methods are `@replaySafe`. `login()` uses `headlessLogin()`, as in `examples/demo-site/invoice-api.ts`.
- `isLoggedOut()`: the menu's **login link is present**. Don't use "the logout link is missing": the 404 page has no
  menu, so an unknown product would cause a needless login and then `SessionExpiredError`. dc `signed-out-by-login-link`.
  The refused login has no menu either; the framework's own check of `startPath` then reports `rejected`.

- [ ] Write the test against the public entry point (`createApi` from `src/index.ts`), the CLI's `runCli` and
  `defaultPlatform()`, so that it covers the real keyring and data folder. Use account `e2e-<random UUID>`, store its
  credentials with `runCli(["credentials", "set", …])`, and remove them in `afterAll`, even after a failure. A subclass
  counts `login()` runs.
  1. Signs in and reads: `getAccountName()` is `"User123"`. Page 1 has product 1, `Box of Chocolate Candy`, and prices
     above 0. Page 2 has other ids. `getProduct(1)` has that name, a description and at least one feature.
     `getProduct(999999)` is `null`. One login in total.
  2. A new API object reuses the saved session: `getAccountName()` works with no login.
  3. An ended session: replace the saved `auth` cookie's value through `AccountStore.loadSession()` and
     `saveSession()`. The next `getAccountName()` works after exactly one login.
  4. A wrong password (second random account): `LoginFailedError` with `reason: "rejected"`, one login, and the message
     doesn't contain the password (compare as a boolean).

  Don't pin the totals: the site may add products.
- [ ] `vitest.e2e.config.ts`: include `build/test/**/*.e2e.js`, `testTimeout` 120,000, no retries, one file at a time.
  The normal config only matches `*.test.js`, so `mise run test` never picks it up.
- [ ] `mise.toml`: `[tasks.test-e2e]`, `depends = ["build"]`, `run = "npx vitest run --config vitest.e2e.config.ts"`.
- [ ] `mise run test-e2e` passes on Windows and in WSL, and `lempuyang credentials list` shows no `e2e-` entry
  afterwards. Commit.

## Task 7: CI

**Files:** `.github/workflows/ci.yml`

- [ ] Runs on `pull_request`, on pushes to `main`, and by hand with a boolean input `e2e` (default false).
  `permissions: contents: read`. Cancel older runs of the same branch. `timeout-minutes: 30`.
- [ ] Matrix of `ubuntu-24.04` and `windows-2025`, `fail-fast: false`. Pin actions by commit:
  `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (v7.0.1) and
  `jdx/mise-action@409a78585f16b1cb5a75497118d8054c35839b01` (v5.6.2).
- [ ] Steps: `mise run setup`, `mise run lint`, `mise run test`. On Ubuntu, first
  `sudo apt-get install -y gnome-keyring dbus xvfb` and `npx playwright install-deps chromium`, and run the tests as
  `xvfb-run -a dbus-run-session -- scripts/with-secret-service.sh mise run test`.
- [ ] With `e2e`, also run `test-e2e`, wrapped in the same way on Ubuntu. Commit.

## Task 8: Documentation

- [ ] **README:** the Limits line (Windows 11 and Linux). Setup on Linux, including `npx playwright install-deps
  chromium`. A new "Linux servers" section: `vault create`, lingering, unlocking over SSH after a reboot, a sample
  `systemctl --user` service, that a program recovers by itself, and the known limits from Design. The `vault` commands,
  Linux paths beside `%LOCALAPPDATA%`, `SecretsLockedError` in the error table, Linux paths for Claude, and
  `mise run test-e2e` with `examples/web-scraping-dev/` as a second example.
- [ ] **docs/:** `index.md` (executive summary, commands, question 10 on CI is answered), `architecture.md` (diagram, module table,
  environment variables `XDG_DATA_HOME` and `XDG_RUNTIME_DIR`, version, layout), `control-flow.md`, `domain-model.md`
  (`WindowsKeyring` is now `Keyring`, plus `Vault`), `state-and-integrations.md` (vault format, paths, variables, error),
  `operations.md` (limits, tests table, the closed `defaultPlatform()` gap, live test), and `design.md` (credentials, data at rest, tools, a
  "Checked on Linux" list with only what was really checked).
- [ ] **Milestones:** in `07-always-on-host.md`, record the passphrase decision, mark secrets, data folder and the `dc`
  links as done, and keep the lock, service, tokens and SSH. Its demo step 4 and "starts by itself" now need an unlock.
- [ ] **Rules**, in `CLAUDE.md`, `docs/operations.md` and `docs/milestones/README.md`: automated tests use only the demo
  site, **except `mise run test-e2e`, which uses web-scraping.dev, a public practice site, with the account it
  publishes**. It is also the one real site that may be named. Update "Windows 11 only" and the command list in `CLAUDE.md`.
- [ ] `grep -rni "windows only\|windows 11 only\|WindowsKeyring" README.md CLAUDE.md docs src test` finds only old plans.
  Commit.

## Task 9: Version, verification and PR

- [ ] `npm version 0.1.0 --no-git-tag-version`. There is one `package.json`; this also updates both places in
  `package-lock.json`. Don't create a tag: the user's GitHub release does. Commit `chore: release 0.1.0`.
- [ ] Run everything under Verification. Report anything that was skipped.
- [ ] Push `feat/linux-support` and open one PR to `main`. `gh` has no version set in mise here: if it doesn't run, ask
  the user rather than changing their global setup. Watch CI, fix failures, then start the workflow by hand with `e2e`
  if GitHub allows it before the file is on `main`. **Don't merge, tag or release.**

## Verification

1. **Windows:** `mise run build`, `mise run test`, `mise run lint`, `mise run test-e2e`. `mise run demo` still reuses a
   session that was saved before the change.
2. **WSL, desktop store:** the same four, with the two test commands under
   `dbus-run-session -- scripts/with-secret-service.sh`.
3. **WSL, server store, with the demo:** `vault create`, `credentials set demo`, `demo-site` and `demo` print the six
   expected lines. After `vault lock`, `demo` says how to unlock.
4. **A real restart:** ask the user first, because it stops everything in their Ubuntu. Run `wsl --terminate Ubuntu`,
   start it again, and check that `demo` reports the locked vault and works after `vault unlock`. Then remove the demo's credentials
   and the test vault.
5. **No Secret Service, no vault:** `credentials list` in plain WSL fails, and names `vault create`.
6. **CI** is green on both systems, with the headed tests not skipped on Ubuntu.
