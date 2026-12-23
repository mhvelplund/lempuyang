# Architecture and module map

[Index](index.md)

## Entry points

| Entry                               | Path                     | What it is                                                                          |
|-------------------------------------|--------------------------|-------------------------------------------------------------------------------------|
| Library `@mhvelplund/lempuyang`     | `src/index.ts`           | `createApi`, `ApiBase`, `replaySafe`, `cached`, `terminalPrompts`, errors and types |
| Adapter `@mhvelplund/lempuyang/mcp` | `src/mcp/index.ts`       | `describeTools`, `serveMcp`, `mcpPrompts`                                           |
| Command `lempuyang`                 | `src/cli/main.ts:runCli` | `credentials set`, `list`, `delete`; `vault create`, `unlock`, `lock`               |
| Demo                                | `examples/demo-site/`    | A fake invoice site and programs that use it                                        |
| Second example                      | `examples/web-scraping-dev/` | A scraper for a public practice site, used by the live test                     |

The package is `private`, version `0.1.0`, ESM, and needs Node 26 or later (`package.json`).

## Boundaries

```mermaid
flowchart TD
  subgraph consumers [Consumers]
    App[Script or app]
    Assistant[AI assistant]
    User[User at a terminal]
  end
  subgraph adapters [Adapters]
    MCP[src/mcp]
    CLI[src/cli]
  end
  subgraph core [Core]
    Wrapper[create-api]
    Call[call]
    Session[session]
    Login[login, headless-login, visible-login, human]
    Pacing[pacing]
    Store[store]
  end
  Platform[src/platform]
  subgraph outside [Outside the process]
    Chromium[Chromium]
    Keyring[System keyring]
    Disk[Files in the data folder]
  end

  App --> Wrapper
  Assistant -->|stdio| MCP
  User --> CLI
  MCP -->|scoped.controlOf| Wrapper
  CLI --> Store
  Wrapper --> Call
  Wrapper --> Store
  Call --> Session
  Session --> Login
  Session --> Pacing
  Session --> Store
  Session --> Chromium
  Store --> Platform
  Platform --> Keyring
  Store --> Disk
```

Rules that the layout keeps:

- **The core doesn't import `src/mcp/`.** A test checks that the main entry point loads neither the MCP SDK nor Zod
  (`test/mcp-tools.test.ts`).
- **The adapter's only way into an API object is `src/scoped.ts:controlOf`**, a `WeakMap` filled by `createApiWith`.
- **OS-dependent code sits behind `src/platform/index.ts:Platform`** (a `SecretStore`, a data folder and, on Linux, a `Vault`).
- **One upward import:** `src/terminal-prompts.ts`, exported by the core, uses `question` from `src/cli/prompt.ts`.

## Module responsibilities

| Module                                | Owns                                                                                    |
|---------------------------------------|-----------------------------------------------------------------------------------------|
| `src/create-api.ts`                   | Option validation, the `Proxy` wrapper, author-rule checks, the cache around a call     |
| `src/api-base.ts`                     | `ApiBase`; binds `page`, `context`, `human` to an instance through a `WeakMap`          |
| `src/call.ts`                         | One call: lease, instance, page, session checks, the single repeat                      |
| `src/session.ts`                      | Browser, working context, generations, shared login, remembered refusals, saving, close |
| `src/login.ts`                        | One headless login in a temporary context; secret removal from errors                   |
| `src/headless-login.ts`               | The form filling behind `ApiBase.headlessLogin`, including second steps                 |
| `src/visible-login.ts`                | Login finished by a person in a window                                                  |
| `src/human.ts`                        | Approval and code requests of one login attempt                                         |
| `src/terminal-prompts.ts`             | A ready-made `HumanPrompts` for terminals                                               |
| `src/totp.ts`                         | TOTP seed parsing and one-use codes (`node:crypto`)                                     |
| `src/scoped.ts`                       | Abandoning a waiting call; the adapter's control handle                                 |
| `src/replay-safe.ts`, `src/cached.ts` | Decorators, each a `WeakMap`/`WeakSet` keyed by the method function                     |
| `src/site-state.ts`, `src/redact.ts`  | Reducing saved state to target hosts; removing secrets from text                        |
| `src/pacing/pacer.ts`                 | Turn queue, spacing, back-off                                                           |
| `src/pacing/page-guard.ts`            | Holding page loads through CDP; spotting 429 and 503                                    |
| `src/store/account.ts`                | Keyring entry names, account folder, session file                                       |
| `src/store/sealed-file.ts`            | AES-256-GCM file format and atomic writes                                               |
| `src/store/result-cache.ts`           | `@cached` entries and invalidation                                                      |
| `src/platform/keyring.ts`             | `@napi-rs/keyring`: Credential Manager, or the Secret Service                           |
| `src/platform/windows.ts`             | The Windows keyring and `%LOCALAPPDATA%`                                                |
| `src/platform/linux.ts`               | Data and runtime folders; choosing between the vault and the keyring                    |
| `src/store/vault.ts`                  | Secrets in encrypted files, opened with a passphrase                                    |
| `src/errors.ts`                       | All public error classes                                                                |
| `src/mcp/server.ts`                   | Tool registration, results, the approval hand-off                                       |
| `src/mcp/answers.ts`                  | Every fixed sentence an assistant can receive                                           |

## Configuration flow

There is no configuration file. The environment variables read are `LOCALAPPDATA` on Windows, and `XDG_DATA_HOME` and
`XDG_RUNTIME_DIR` on Linux. Everything else comes from the `CreateApiOptions` object (`src/create-api.ts`), and secrets
from the keyring or vault.

| Option              | Default                                   | Used for                                                                         |
|---------------------|-------------------------------------------|----------------------------------------------------------------------------------|
| `site`              | required                                  | Keyring entry names and data folder. Case is ignored.                            |
| `account`           | `"default"`                               | Same                                                                             |
| `baseURL`           | required, `http` or `https`               | Playwright base URL, the host whose state is kept, part of each cache key        |
| `startPath`         | `"/"`                                     | Verifying a login and checking before an unsafe method. Must need a login.       |
| `sessionHosts`      | `[]`                                      | More hosts whose state is kept. Host names only.                                 |
| `minPageIntervalMs` | `1000`                                    | Spacing of page loads. Not validated.                                            |
| `cacheDir`          | `cache` in the account folder             | `@cached` results                                                                |
| `prompts`           | none                                      | How a login reaches the user                                                     |
| `launch`            | `{ channel: "chromium", headless: true }` | Merged over these defaults and given to `chromium.launch`                        |
| `context`           | none                                      | Given to `browser.newContext`. `baseURL` and `storageState` can't be overridden. |

`createApi()` validates these, builds an `AccountStore`, `SessionManager` and `ResultCache`, and constructs the class
once to check its fields. It starts no browser and reads no secret.

Framework timeouts that aren't options:

| What                                | Value                       | Where                                   |
|-------------------------------------|-----------------------------|-----------------------------------------|
| Navigation timeout                  | 60 s                        | `src/pacing/page-guard.ts:guardContext` |
| Wait for a result after submitting  | 15 s, `LoginForm.timeoutMs` | `src/headless-login.ts`                 |
| Phone approval                      | 2 min                       | `src/human.ts`                          |
| Typed code                          | 5 min                       | `src/human.ts`                          |
| Visible login, after `login()` ends | 5 min                       | `src/visible-login.ts`                  |

`authenticate({ timeoutMs })` replaces the last three.

## Build and dependencies

- **Two compilations** (`mise.toml`, task `build`): `tsconfig.json` builds `src/` to `dist/` (the package);
  `tsconfig.test.json` builds `src`, `test` and `examples` to `build/`.
- **Vitest runs the compiled tests** in `build/test/` (`vitest.config.ts`), because Node can't run decorator syntax.
  Build after every edit before running one file:

  ```text
  mise run build
  mise exec -- npx vitest run build/test/cached.test.js
  ```

- **Runtime dependency:** `@napi-rs/keyring`. **Peers:** `playwright`; optionally `@modelcontextprotocol/server` and
  `zod` for the adapter. The author's project therefore picks the Playwright version.
- **Pinned tools:** Node, `dc` and `dc-typescript` in `mise.toml`; packages in `package-lock.json`.
- **CI** (`.github/workflows/ci.yml`): lint and tests on Ubuntu and Windows for every pull request. The live test runs
  only when the workflow is started by hand with `e2e`.
- **License:** MIT.

## Layout

```text
src/                 framework (cli/, mcp/, pacing/, platform/, store/)
test/                unit and browser tests, helpers.ts, fixtures/
examples/demo-site/  fake site, its sample API and demo programs
examples/web-scraping-dev/  scraper for a public practice site
scripts/             a throwaway keyring for tests on Linux
docs/                these pages; milestones/ holds the plans still to build
```
