# Lempuyang developer documentation

This is the entry point for working **on** Lempuyang. For **using** it, start with the [README](../README.md).

## Executive summary

Lempuyang is a TypeScript framework that puts a typed API in front of a website that has none. An author writes one
class that extends `ApiBase` (`src/api-base.ts`), with a `login()`, an `isLoggedOut()` and ordinary Playwright scraping
methods. `createApi()` (`src/create-api.ts:createApi`) returns a wrapper whose calls handle credentials, saved sessions,
re-login, two-factor steps, pacing and result caching. A separate adapter (`src/mcp/`) offers the same object to an AI
assistant as MCP tools. It runs on Windows 11 and Linux (`src/platform/index.ts:defaultPlatform`), and the browser runs
inside the program that uses the API.

## Mental model

The object you get from `createApi()` is **not** an instance of the author's class. It is a `Proxy` over one long-lived
`SessionManager` (`src/session.ts`). Each call borrows a signed-in Playwright `BrowserContext` from that manager, makes
a **new instance of the class and a new page**, runs one method, asks `isLoggedOut()` whether the result can be trusted,
and throws the instance away. So think of the author's class as a stateless script with authentication supplied from
outside, not as a service object. Everything that lasts (session, keys, pacing, cache) belongs to the framework.

The hard problem it solves is not knowing whether a method may be run twice. A method marked `@replaySafe` is rerun once
after a re-login. Any other method is never run twice: the session is checked *before* it starts, and if it is lost
during the method the caller gets `SessionExpiredError` with `mayHavePartlyCompleted: true`.

## Core invariants

Break one of these and the framework has failed at its purpose.

| Invariant                                                                                                              | Enforced by                                                                                                    |
|------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------|
| A method that isn't `@replaySafe` is never run a second time by the framework                                          | `src/call.ts:runCall`                                                                                          |
| A login page is never returned as a successful result                                                                  | `src/call.ts:runCall`, `isLoggedOut()` after every method                                                      |
| Credentials that `headlessLogin()` saw refused are not submitted again without `authenticate()` or a new `createApi()` | `src/session.ts:SessionManager` (`blocked`). See the [gap for custom `login()`](operations.md#account-lockout) |
| A login shows at most one phone approval                                                                               | `src/human.ts:LoginHuman.requestApproval`                                                                      |
| Sessions and cached results are only written encrypted, with a key kept in the keyring or vault                        | `src/store/sealed-file.ts`, `src/session.ts:SessionManager.persist`                                            |
| Only the target site's cookies and storage are saved                                                                   | `src/site-state.ts:keepSiteState`                                                                              |
| Login errors leave the framework with credentials removed and no `cause`                                               | `src/login.ts:performLogin`                                                                                    |
| Saving a session never fails a call                                                                                    | `src/session.ts:SessionManager.save`                                                                           |
| A tool that changes something isn't offered to an assistant unless the author allows it                                | `src/mcp/server.ts:ToolHost.createServer`                                                                      |
| The browser is not disguised, and no CAPTCHA is solved                                                                 | no code does either; `src/session.ts:SessionManager.prepare` launches plain Chromium                           |

The application owns one thing the framework can't check: whether `isLoggedOut()`, `startPath`, `@replaySafe` and a
tool's `effect` tell the truth.

## Scope

- **For:** one person's access to what their own accounts can already see.
- **Not for:** bulk collection, republishing, use by other people, or evading bot detection. A site that refuses an
  automated browser isn't supported.
- **Not a goal:** wrapping or replacing Playwright's API, or a general web API.
- **Each API project** should check its site's terms and say what is known in its README. Paying for access doesn't
  always include automated or AI use.

## Reading order

| Page                                                | Answers                                                                    |
|-----------------------------------------------------|----------------------------------------------------------------------------|
| [Architecture and module map](architecture.md)      | Where is everything, what depends on what, how is it configured and built? |
| [Domain model](domain-model.md)                     | What are the types, who owns what, and what must an API author obey?       |
| [Control flow](control-flow.md)                     | What happens on a call, a login, a failure?                                |
| [State and integrations](state-and-integrations.md) | What is stored where, what leaves the process, which errors exist?         |
| [Operations and gotchas](operations.md)             | What will bite me, what is untested, what are the working rules?           |

Two other sources matter:

- **Director's comments.** Code carries `<dc key/>` anchors whose reasoning is in [`.dc.yaml`](../.dc.yaml). Read the
  entry before editing anchored code.
- **[Milestones](milestones/README.md).** Milestones 1 to 4 are built and described here. 5 onwards are plans, not
  behavior.
- **[Design](design.md).** Still holds the goals and the plans for later milestones. It is removed when the last one is
  finished; where it differs from these pages, these pages win.

## Commands

Tools come from `mise.toml`. Install [mise](https://mise.jdx.dev/), then:

```text
mise trust
mise install
mise run setup     # npm ci, then install Chromium
mise run build     # deletes dist/ and build/, then compiles both
mise run test      # build, then all tests
mise run lint      # type check, then dc lint on src, test and examples
mise run test-e2e  # build, then the live test against web-scraping.dev
```

On Linux, `mise run test` needs a Secret Service: see [tests](operations.md#tests).

## How to read the tags

Claims cite `path:Symbol` and come from reading that code. Two tags mark the rest:

- **`[INFERRED]`** follows from the code but no test or comment states it.
- **`[UNVERIFIED]`** depends on something outside this repository (Playwright, Chromium, Windows, the MCP SDK, another
  project), or on a manual check that was recorded once and not repeated.

## Open questions and follow-ups

These need a human decision. None was changed while writing these pages.

1. **Custom `login()` and account lockout.** A `login()` that submits a password itself and then throws is classed
   `reason: "error"`, so the next call submits again. Should the framework treat that as rejected, as `headlessLogin()`
   does? [Details](operations.md#account-lockout).
2. **`authenticate()` drops a remembered rejection** even when its attempt then fails for an unrelated reason. Intended?
3. **Cache entries aren't keyed by implementation class.** Two classes with the same site, account, `baseURL` and method
   name share entries. Add the class name, or document it as a rule?
4. **Flaky visible-login tests.** While these pages were written, one `mise run test` had 3 failures (two were
   `Timed out in waitUntil!` in `test/visible-login.test.ts`) and the next run passed all 376. Worth a look.
5. **`minPageIntervalMs` isn't validated.** `NaN` silently turns spacing off `[INFERRED]`.
6. **`launch: { headless: false }`** makes ordinary calls open windows, although the framework otherwise never does.
   Allow or refuse?
7. **A tool's `effect` and a method's `@replaySafe`** are declared separately and never compared. Should a `"reads"`
   tool require replay-safe calls?
8. **Claude Desktop** has not been tried against the MCP adapter `[UNVERIFIED]`.
9. **The reference project** of milestone 4 lives outside this repository, so its state and its rules can't be checked
   here `[UNVERIFIED]`.
