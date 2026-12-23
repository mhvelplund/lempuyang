# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Lempuyang is a TypeScript framework that puts a typed API in front of a website that has none: the author writes one
class with Playwright, and login, saved sessions and re-login happen automatically. Windows 11 and Linux.
`docs/index.md` is the developer documentation; `README.md` is the user documentation.

## Commands

Tools (Node 26, `dc`) come from `mise.toml`.

```text
mise run setup     # npm ci, then install Chromium
mise run build     # deletes dist/ and build/, then compiles both
mise run test      # build, then all tests
mise run lint      # type check, then dc lint on src, test and examples
mise run test-e2e  # build, then the live test against web-scraping.dev
```

Vitest runs the **compiled** tests in `build/test/`, so build after every edit before running one file:

```text
mise run build
mise exec -- npx vitest run build/test/cached.test.js      # one file
mise exec -- npx vitest run build/test/cached.test.js -t "part of the test name"
```

Demo: `mise run demo-site` in one terminal, `mise run demo` in another (credentials setup is in the README).

## Architecture

**A call.** `createApi()` (`src/create-api.ts`) returns a Proxy, not an instance of the author's class. It exposes the
public prototype methods below `ApiBase`, plus `authenticate`, `close` and `invalidate`. Each call goes:

1. `@cached` lookup (`src/store/result-cache.ts`). A hit touches no browser.
2. `runCall()` (`src/call.ts`) takes a lease on a signed-in context from `SessionManager` (`src/session.ts`), and makes
   a **new instance and page** for the call. `page`, `context` and `human` are bound through a WeakMap in
   `src/api-base.ts`, so class fields don't survive between calls.
3. `isLoggedOut()` is checked after the method. Only `@replaySafe` methods are ever run again. Others check `startPath`
   first, and end in `SessionExpiredError` if signed out afterwards.

**Sessions.** `SessionManager` shares one login attempt among callers, numbers each working context (its generation),
and remembers a rejected or missed login until `authenticate()`. Login runs in a temporary context (`login.ts`, or
`visible-login.ts` when headed); `headless-login.ts` and `human.ts` handle two-factor steps. State is reduced to the
target hosts (`site-state.ts`) and saved encrypted (`store/sealed-file.ts`), with the key and credentials in the keyring
or, on a Linux server, the vault (`store/account.ts`, `store/vault.ts`). `pacing/` spaces page loads and turns 429/503 into `RateLimitedError`.

**MCP adapter.** `src/mcp/` is a separate entry point (`./mcp`) with optional peer dependencies; the core must not
import it. It reaches into an API object only through `controlOf()` (`src/scoped.ts`), which lets a tool call be
abandoned while it waits, never once its method runs.

**Test seam.** OS-dependent code sits behind `Platform` (`src/platform/`). Tests call `createApiWith()` with an
in-memory secret store and a temporary data folder, against the demo site in `examples/demo-site/`; start from
`test/helpers.ts`. `test/types.test.ts` holds `@ts-expect-error` checks that only the build verifies.
`test/keyring.test.ts` uses the real Windows keyring under a unique service name.

## Director's comments

Code has `<dc key/>` anchors whose reasoning is in the root `.dc.yaml`, often with "Do not change if" conditions. Read
the entry before editing anchored code (`directors-commentary` skill). Keep source comments short and put reasoning
there; `mise run lint` checks the two with `dc lint`.

## Rules

A change is finished when `build`, `test` and `lint` pass, non-obvious decisions have a director's comment, the README
covers anything new a user can do, and the pages under `docs/` describe the new behaviour. `docs/design.md` is removed
after the last milestone; until then keep it true to the code. Milestones are in `docs/milestones/`; milestones 1 to 4 are built.

- Automated tests use only the demo site and made-up credentials. The one exception is `mise run test-e2e`, which uses
  web-scraping.dev, a public practice site, with the account it publishes. Never print a secret, including in a failed
  assertion.
- Never commit a real site's name, personal details or real account data. Such notes go in `.ignore/`.
- No CAPTCHA solving, browser disguise or other detection avoidance.
- Pin versions in `mise.toml` and `package-lock.json`.
