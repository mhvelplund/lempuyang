# Milestones

Each milestone ends with something new to show. Read the [design](../design.md) first: it defines every name and rule
used here.

| # | Milestone | What you can show | Needs |
|---|---|---|---|
| 1 | [MVP](01-mvp.md) | A session expires and nobody has to do anything | – |
| 2 | [TOTP and human fallback](02-totp-and-human-fallback.md) | Headless two-factor login, and a clean handover to a person | 1 |
| 3 | [MCP adapter](03-mcp-adapter.md) | Claude answers a question from a site that has no API | 1, 2 |
| 4 | [Reference implementation](04-reference-implementation.md) | Claude searches a real site | 1, 2, 3 |
| 5 | [Phone handover](05-phone-handover.md) | A CAPTCHA appears, your phone buzzes, and the work continues | 1, 2, 3 |
| 6 | [Diagnostics](06-diagnostics.md) | Finding a broken scraper from its saved evidence | 1, 3 |
| 7 | [Always-on host](07-always-on-host.md) | Your computer is off, and a server still gets its answer | 1, 2, 3, 5 |

The numbers are the recommended order. Until milestone 7, the user's Windows computer is assumed to be on. Ideas without
a milestone are in [Later](later.md).

## Rules for every milestone

A milestone is finished when:

1. Its demo works from a clean checkout, following only the written steps.
2. Its acceptance tests and all earlier ones pass with `mise run test`.
3. `mise run build` and `mise run lint` pass. `lint` includes `dc lint` on the TypeScript folders.
4. Non-obvious decisions have a director's comment, as described in the
   [design](../design.md#directors-commentary).
5. The README covers anything new that a user can do.
6. Any difference from the design is written back into the design.

While building:

- **Check the risks first.** Each file lists assumptions that nobody has tested. If one is false, stop and update the
  design before building on it.
- **Stay in scope.** Put new ideas in a later milestone.
- **Use only the demo site in automated tests,** never a real website.
- **Use made-up credentials in tests.** Tests that touch the real Windows keyring use a unique service name and remove
  their entries even when they fail.
- **Keep private things private.** Never commit the name of a real site, personal details, or data from a real account.
  Such notes belong in `.ignore/`, which Git ignores. The public documents may mention those files, but not what they
  say.
- **Never print a secret,** including in a failed assertion.
- **Pin versions** in `mise.toml` and `package-lock.json`.
