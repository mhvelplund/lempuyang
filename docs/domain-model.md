# Domain model

[Index](index.md)

## Types

```mermaid
classDiagram
  direction LR
  class ApiBase {
    <<abstract>>
    #page
    #context
    #human
    #waitForTurn()
    #headlessLogin()
    #login()*
    #isLoggedOut()*
  }
  class AuthorApi {
    public async methods
  }
  class Wrapper {
    <<Proxy>>
    authenticate()
    close()
    invalidate()
  }
  class SessionManager {
    generation
    blocked
    pending login
  }
  class Working {
    browser
    context
    state
    key
    leases
    expired
  }
  class Lease {
    context
    generation
    freshLogin
    release()
  }
  class Pacer {
    turn()
    ready()
    limit()
  }
  class AccountStore
  class ResultCache
  class Platform {
    <<interface>>
    dataRoot
  }
  class SecretStore {
    <<interface>>
  }
  class Keyring
  class Vault

  ApiBase <|-- AuthorApi
  Wrapper ..> AuthorApi : new instance per call
  Wrapper "1" *-- "1" SessionManager
  Wrapper "1" *-- "1" ResultCache
  Wrapper "1" *-- "1" AccountStore
  SessionManager "1" *-- "1" Pacer
  SessionManager "1" o-- "0..1" Working : current
  SessionManager ..> Lease : acquire()
  Lease "*" --> "1" Working
  SessionManager --> AccountStore
  ResultCache --> AccountStore
  AccountStore --> Platform
  Platform *-- SecretStore
  SecretStore <|.. Keyring
  SecretStore <|.. Vault
```

```mermaid
classDiagram
  direction LR
  class Human {
    <<interface>>
    waitForApproval()
    askForCode()
  }
  class HumanPrompts {
    <<interface>>
    showApproval()
    askForCode() optional
  }
  class LoginHuman
  class ToolHost
  class ApiControl {
    <<interface>>
    signIn()
    scoped()
  }
  Human <|.. LoginHuman
  LoginHuman --> HumanPrompts : uses
  HumanPrompts <|.. terminalPrompts
  HumanPrompts <|.. mcpPrompts
  ToolHost --> ApiControl : controlOf()
  ToolHost ..> mcpPrompts : requires
```

`terminalPrompts` and `mcpPrompts` are factory functions that return `HumanPrompts`, not classes.

## Public types

| Type                            | Where                                 | Notes                                                                                          |
|---------------------------------|---------------------------------------|------------------------------------------------------------------------------------------------|
| `ApiMethods<T>`                 | `src/create-api.ts`                   | The members of `T` that return a promise. Others are removed, so calling them doesn't compile. |
| `ApiSession`                    | `src/create-api.ts`                   | `authenticate`, `close`, `Symbol.asyncDispose`                                                 |
| `ApiCache<A>`                   | `src/create-api.ts`                   | `invalidate(method?, ...args)`, typed against the API                                          |
| `Credentials`                   | `src/api-base.ts`                     | `username`, `password`, and `totp()` when a seed is stored. `login()` never gets the seed.     |
| `LoginForm`, `CodeField`        | `src/api-base.ts`                     | Locators that describe a login to `headlessLogin()`                                            |
| `HumanRequest`                  | `src/human.ts`                        | `site`, `account`, `message`, `expiresAt`, `signal`                                            |
| `Tool<A, S>`                    | `src/mcp/describe-tools.ts`           | `description`, `effect: "reads" \| "changes"`, Zod `input`, `call(api, input)`                 |
| `StoredCredentials`, `TotpSeed` | `src/store/account.ts`, `src/totp.ts` | Internal. What the keyring entry holds.                                                        |

The error classes are listed under [errors](state-and-integrations.md#errors).

## Ownership and lifetimes

| Thing                                             | Created                                         | Ends                                                     |
|---------------------------------------------------|-------------------------------------------------|----------------------------------------------------------|
| Wrapper, `SessionManager`, `Pacer`, `ResultCache` | `createApi()`                                   | `close()`, after running calls finish                    |
| Headless browser                                  | First call that needs it; again if disconnected | `close()`                                                |
| Working `BrowserContext`                          | Saved session loaded, or login succeeded        | Replaced by a newer one **and** its last lease released  |
| `Lease`                                           | `SessionManager.acquire`                        | `release()` in `runCall`'s `finally`; safe to call twice |
| API instance and page                             | Per attempt of a call                           | End of that attempt; the page is closed                  |
| Login context                                     | Per login or saved-session check                | Always closed afterwards                                 |
| Visible browser                                   | `authenticate({ headed: true })`                | Closed when the login ends, however it ends              |
| `LoginHuman`                                      | Per login attempt                               | `dispose()` aborts its open requests                     |

**Generations.** Each login makes a working context with the next number (`src/session.ts:SessionManager.replace`). A
call that finds itself signed out reports the number it used (`markExpired`). If a newer one already exists, the report
is ignored, so ten calls failing together cause one login. Only the newest generation is saved. Numbers restart in each
process.

**State on the instance.** `page`, `context` and `human` are not fields. `src/api-base.ts:bindInstance` stores them in a
`WeakMap`, so an object made with `new` throws on `this.page`, and `this.human` throws outside `login()`.

## Rules for API authors

```ts
class InvoiceApiImpl extends ApiBase {
  protected async login(page: Page, credentials: Credentials) { /* usually this.headlessLogin(...) */ }
  protected async isLoggedOut(page: Page) { return new URL(page.url()).pathname.startsWith("/login"); }

  @replaySafe
  async getInvoices() { /* ordinary Playwright on this.page */ }

  async updateInvoice(id: string, amount: number) { /* never repeated */ }
}
```

The full sample is `examples/demo-site/invoice-api.ts`.

**Checked when `createApi()` runs** (it throws `LempuyangError`):

- `authenticate`, `close` and `invalidate` are reserved.
- A field can't hold a function (`getX = async () => …`). Use a method, or `#getX` for a private helper.
- A `@cached` method must also be `@replaySafe`, and `maxAgeMs` must be above zero.

**Checked by the compiler:**

- A public method that doesn't return a promise is left out of the wrapper's type.

**Not checked. You must get these right:**

| Rule                                                                                                      | If you don't                                                           |
|-----------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------|
| `isLoggedOut()` is `true` on **every** page not usable as a signed-in user (form, TOTP prompt, challenge) | A login page is returned as an empty result                            |
| `isLoggedOut()` doesn't navigate or wait for elements                                                     | It runs once a second during approvals and visible logins              |
| `startPath` needs a login                                                                                 | The checks prove nothing                                               |
| `@replaySafe` only where running twice is harmless                                                        | A change is made twice                                                 |
| An update waits for the site's answer before returning                                                    | A login page that arrives late goes unnoticed, and success is reported |
| Arguments of a cached method are plain data                                                               | The call throws                                                        |
| Constructors take no arguments and have no side effects                                                   | The class is constructed at `createApi()`, per call and per login      |
| Pages opened through `this.context` are closed and checked by you                                         | The framework only checks `this.page`                                  |
| `await this.waitForTurn()` before `context.request`                                                       | The request isn't paced                                                |

## What the wrapper exposes

`src/create-api.ts:publicMethods` collects prototype methods from the class up to, not including, `ApiBase`, plus
`authenticate`, `close`, `invalidate` and `Symbol.asyncDispose`. Every other property is `undefined`, including `then`,
so that `await createApi()` doesn't treat the wrapper as a promise.

- `login` and `isLoggedOut` are never exposed.
- TypeScript's `protected` and `private` don't exist at runtime. Such a method is hidden by the types only, and untyped
  code can call it. Use `#name` for real privacy.
- `this.getInvoices()` inside another method skips the wrapper: same instance and page, no session check, no cache.
- `@replaySafe` and `@cached` mark the method function itself, so inherited methods keep their marks, and an override
  needs its own.
