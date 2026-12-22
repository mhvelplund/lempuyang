# Milestone 4 (Result Cache) Plan

> Also use the `directors-commentary` skill whenever a step says "dc". Reviewers use the session's model or a smaller one.

**Goal:** Any lempuyang API method can keep its results with a `@cached()` decorator, so that a repeated question
doesn't load the site again.

**Spec:** This file, `docs/design.md` and `docs/milestones/04-reference-implementation.md`. The plan for the reference
project is private, in `.ignore/reference-site/`.

## Choices

- What a method returns is cached, not pages or requests, so a page's scripts run untouched. A larger `limit` is a
  different question, so it reads the site.
- Entries are encrypted, as the design requires for everything lempuyang saves.
- `@cached()` requires `@replaySafe`, or a cached update would silently never be sent.
- `version` in the decorator, because permanent entries would otherwise keep their old shape after a scraper is fixed.
- `null` and `undefined` aren't cached, so "not found" is never permanent.
- A decorator in lempuyang rather than a layer in each project: every API gets it, and a hit needs no browser or login.

## Global constraints

- This repository never names or describes the reference site.
- Windows 11 only, exact versions, standard decorators, no change to the user agent or `navigator.webdriver`, one-line
  comments with the reasoning in the root `.dc.yaml`.
- Saved sessions must stay readable: don't change the additional data used for `kind: "session"`.
- Tests use made-up credentials and never contact a real site.

## Review focus

1. A signed-out or failed call is never stored.
2. The username changes while a program is running: the old user's results aren't stored under the new user's key.
3. `invalidate()` is called while the same method is running: the older result isn't stored afterwards.
4. The cache can't be written: the call still returns its result, with a warning.

## Changes made while building

- `write()` takes the revision from before the result was read, and writes and removals are queued, so that an
  invalidation during a write also wins.
- `verifiedKey(key)` takes the key of the session that produced the result, because a new login during a call replaces
  the current key.
- The cache key is taken from a copy of the arguments made before the method runs.

---

## Interface

```ts
interface CachedOptions {
  maxAgeMs?: number;   // Default: kept until invalidated
  version?: number;    // Default 1. Raise it when the result's shape or parsing changes.
}
function cached(options?: CachedOptions): (method: Function, context: ClassMethodDecoratorContext) => void;

interface CreateApiOptions { cacheDir?: string }   // Default: "cache" in the account's data folder

interface ApiCache<A> {
  /** Everything, one method's results, or the result for these arguments. */
  invalidate<K extends keyof A & string>(
    method?: K,
    ...args: A[K] extends (...args: infer P) => any ? P | [] : never
  ): Promise<void>;
}
// createApi() returns ApiMethods<T> & ApiSession & ApiCache<ApiMethods<T>>
```

```ts
@replaySafe
@cached({ maxAgeMs: 3_600_000 })
async getInvoices(): Promise<Invoice[]> { … }

await invoices.invalidate("getInvoice", "INV-002");
```

## Rules

- **A hit** starts no browser, needs no credentials, uses no page turn, and works while the site has asked for fewer requests.
- **A call made through `this`** inside another method isn't cached, because it doesn't go through the wrapper.
- **The key** is made from method name, `version`, `baseURL` and arguments. Property order and properties set to `undefined` don't matter. Site and account are separated by folder and encryption key.
- **Arguments must be plain data:** strings, finite numbers, booleans, `null`, `undefined`, arrays and plain objects. Anything else throws a `LempuyangError` before the site is contacted.
- **Results** are written with `v8.serialize`, so dates and maps survive but class instances become plain objects.
- **A damaged, expired or unreadable entry** is a miss. A missing encryption key makes every entry a miss, so changing the username or deleting the credentials ends the use of old results.
- `invalidate` becomes a reserved name. Naming a method that isn't `@cached` throws.
- `invalidate()` deletes only this account's folder inside `cacheDir`, never `cacheDir` itself.

## Files

```text
src/cached.ts                new: the decorator and cachePolicy(method)
src/store/result-cache.ts    new: keys, reading, writing, deleting
src/store/sealed-file.ts     Binding also accepts kind "cache" with an entry name
src/store/account.ts         getKey() becomes public
src/session.ts               verifiedKey()
src/create-api.ts            cacheDir, invalidate, and the cache around runCall()
src/index.ts                 exports cached, CachedOptions, ApiCache
test/cached.test.ts, test/result-cache.test.ts    new
```

### Task A1: Encrypted result store

**Produces:**

```ts
type Binding = { site: string; account: string } & ({ kind: "session" } | { kind: "cache"; entry: string });

class ResultCache {
  constructor(account: AccountStore, options: { cacheDir?: string; baseURL: string });
  read(name: string, args: unknown[], policy: CachedOptions): Promise<{ value: unknown } | null>;
  write(name: string, args: unknown[], policy: CachedOptions, value: unknown, key: Buffer): Promise<void>;
  remove(name?: string, args?: unknown[], policy?: CachedOptions): Promise<void>;
}
```

- **Folder:** `<cacheDir>/<account id>/<method>/<entry>.bin`, where the account id is the existing folder name in `AccountStore`. `<method>` is the first 16 hexadecimal characters of the name's SHA-256. `<entry>` is an HMAC-SHA256 of the canonical key text with the account's key, because a plain hash of a short number could be guessed.
- **Content:** `{ storedAt, value }`, sealed with `seal()` and written with `writeAtomic()`, both reused from `src/store/sealed-file.ts`. The entry name is part of the additional data, so a renamed file fails to open.

- [ ] **Step 1: Write failing tests** in `test/result-cache.test.ts`, with `testPlatform()` and a temporary folder:
  - a value with a `Date` and a nested array comes back equal
  - `{a: 1, b: 2}` and `{b: 2, a: 1, c: undefined}` are the same entry; `[undefined]` and `[null]`, `1` and `"1"`, two versions, two base URLs and two accounts aren't
  - a function, `Date`, `NaN` or class instance as an argument throws
  - an entry older than `maxAgeMs` is a miss and its file is gone; without `maxAgeMs`, one stored ten years ago is a hit
  - an altered file, a file renamed to another entry, and a replaced key are misses
  - no file or file name contains the method name, the argument or the value
  - `remove()` with one entry, one method and no arguments deletes just that, and a neighboring file in `cacheDir` survives
  - a session sealed before this change still opens (fixture bytes made with the current code)
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3: Implement.** Add dc entries: `cache-entry-names` (why HMAC) and an update to `binding`.
- [ ] **Step 4:** Run them, then the whole suite. Commit `feat: add an encrypted result store`.

### Task A2: The decorator and the call path

**Consumes:** `ResultCache`. **Produces:** the public interface above, and `SessionManager.verifiedKey(): Promise<Buffer | null>`, the session's key if it is still the stored one.

A call to a cached method goes: read → on a miss, `runCall()` → if the value isn't `null` or `undefined`, and nothing was invalidated since the call began, write with `verifiedKey()`. A failed write calls `process.emitWarning` with the error code only, like `warnNotSaved()` in `src/session.ts`. All of it runs inside `session.run()`, so `close()` waits for it. Both the normal and the scoped (MCP) wrapper use the same `ResultCache`.

- [ ] **Step 1: Write failing tests** in `test/cached.test.ts`, with subclasses of `InvoiceApiImpl` and `demoSetup()`, counting through `stats()`:
  - the second call loads no page; neither does one from a new `createApi()`, which also starts no browser (`launch` with a bad `executablePath`)
  - different arguments load separately
  - `invalidate(name, ...args)`, `invalidate(name)` and `invalidate()` each cause the expected loads
  - a session that expires during the call stores the real result, not the login page's
  - a method that throws, or returns `null`, runs again next time
  - Review focus 2, 3 and 4
  - `cacheDir` is used, and the default is inside the account's folder, so `credentials delete` removes it
  - `@cached()` without `@replaySafe` makes `createApi()` throw, in either order of the two decorators when both are present it doesn't
  - an implementation that defines `invalidate`, an empty `cacheDir`, a `maxAgeMs` that isn't positive, and `invalidate("updateInvoice", …)` all throw
  - through `mcpClient()`: a hit answers while the site is unreachable, and a tool can call `api.invalidate()`
- [ ] **Step 2: Add to `test/types.test.ts`:** a wrong method name and a wrong argument type in `invalidate()` don't compile, and `createApi()`'s result fits `serveMcp()` with `describeTools<Greeter & ApiCache<Greeter>>()`.
- [ ] **Step 3:** Run them and see them fail. Implement. dc entries: `cache-outside-the-call`, `cached-needs-replay-safe`, `cache-with-verified-key`.
- [ ] **Step 4:** `mise run test` and `mise run lint`. Commit `feat: add @cached() for API methods`.

### Task A3: Documents

- [ ] **README:** a "Caching" section with the decorator, `cacheDir`, `invalidate()`, the plain data rule, and that a cached result can be out of date. Add `invalidate` to the reserved names.
- [ ] **`docs/design.md`:** public interface, author rules, step 0 in "What happens on a call", the reserved names, "Data at rest" (cache entries, and that files in a custom `cacheDir` stay behind, unreadable, after `credentials delete`), and known limits: no size limit, and parallel identical calls each load the page.
- [ ] **`docs/milestones/04-reference-implementation.md`:** caching in scope, behavior and acceptance tests, in general words ("a listing", "a search").
- [ ] Copy Part A, without naming the site, to `docs/superpowers/plans/2026-12-22-milestone-4-result-cache.md`. Put Part B in `.ignore/reference-site/plan.md`, and update `.ignore/reference-site/milestone-04.md`: package name, caching, and that lempuyang did change.
- [ ] Search the diff for the site's name. Commit `docs: describe caching`.
