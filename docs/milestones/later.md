# Later

Ideas that are useful but not planned. Each needs its own milestone file before anyone builds it.

## Attaching to a browser that is already open

Playwright can connect to a running Chrome in which the user has already signed in. This suits sites where the user
always wants to sign in personally. It isn't headless, Chrome keeps the session outside lempuyang's encryption, and the
debugging port lets other local programs control that browser. It must not be used to get past a site that refuses
headless sessions.

## Saving `sessionStorage`

Needed only for a site that keeps its login there. See [Known limits](../operations.md#known-limits).
