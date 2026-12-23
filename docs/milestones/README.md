# Milestones

Each milestone ends with something new to show. Read the [developer documentation](../index.md) first: it describes what
is built.

**Milestones 1 to 4 are done.** Their documents have been removed, and what still applies is in the
[developer documentation](../index.md). Only the unbuilt milestones keep a document of their own.

| # | Milestone                              | Status                                                                                                                                  | What you can show                                            | Needs      |
|---|----------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------|------------|
| 1 | MVP                                    | Done, see [control flow](../control-flow.md#a-call)                                                                                     | A session expires and nobody has to do anything              | –          |
| 2 | TOTP and human fallback                | Done, see [login](../control-flow.md#login)                                                                                             | Headless two-factor login, and a clean handover to a person  | 1          |
| 3 | MCP adapter                            | Done, see [MCP surface](../state-and-integrations.md#mcp-surface)                                                                       | Claude answers a question from a site that has no API        | 1, 2       |
| 4 | Reference implementation               | Done, see [result cache](../state-and-integrations.md#result-cache) and [the reference project](../operations.md#the-reference-project) | Claude searches a real site                                  | 1, 2, 3    |
| 5 | [Phone handover](05-phone-handover.md) | Planned                                                                                                                                 | A CAPTCHA appears, your phone buzzes, and the work continues | 1, 2, 3    |
| 6 | [Diagnostics](06-diagnostics.md)       | Planned                                                                                                                                 | Finding a broken scraper from its saved evidence             | 1, 3       |
| 7 | [Always-on host](07-always-on-host.md) | Planned                                                                                                                                 | Your computer is off, and a server still gets its answer     | 1, 2, 3, 5 |

The numbers are the recommended order. Until milestone 7, the user's Windows computer is assumed to be on. Ideas without
a milestone are in [Later](later.md).

## Rules for every milestone

A milestone is finished when:

1. Its demo works from a clean checkout, following only the written steps.
2. Its acceptance tests and all earlier ones pass with `mise run test`.
3. `mise run build` and `mise run lint` pass. `lint` includes `dc lint` on the TypeScript folders.
4. Non-obvious decisions have a director's comment, as described in the
   [working rules](../operations.md#directors-commentary).
5. The README covers anything new that a user can do.
6. The [developer documentation](../index.md) describes the new behavior.

While building:

- **Check the risks first.** Each file lists assumptions that nobody has tested. If one is false, stop and update the
  milestone file before building on it.
- **Stay in scope.** Put new ideas in a later milestone.
- **Use only the demo site in automated tests,** never a real website. The one exception is `mise run test-e2e`, which
  uses web-scraping.dev, a public practice site, with the account it publishes. It is the one real site that may be
  named.
- **Use made-up credentials in tests.** Tests that touch the real Windows keyring use a unique service name and remove
  their entries even when they fail.
- **Keep private things private.** Never commit the name of a real site, personal details, or data from a real account.
  Such notes belong in `.ignore/`, which Git ignores. The public documents may mention those files, but not what they
  say.
- **Never print a secret,** including in a failed assertion.
- **Pin versions** in `mise.toml` and `package-lock.json`.
