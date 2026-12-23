# Milestone 6: Diagnostics

## Goal

Scrapers break when sites change. When one does, its author can see what the browser saw, without lempuyang leaving
private pages readable on disk.

## Demo

With the demo site running and credentials stored:

```text
mise run demo-broken
node dist/cli/main.js evidence list
node dist/cli/main.js evidence open <id>
node dist/cli/main.js doctor demo
```

Expected:

1. `demo-broken` uses a sample API with a wrong selector. It fails and prints an evidence ID.
2. `evidence list` shows the ID, time, site, account and method.
3. `evidence open` shows the failure in Playwright's trace viewer. When the viewer closes, the readable copy is deleted.
4. `doctor` reports that Node, the browser, the keyring, the credentials and the saved session are all fine, so the
   scraper is at fault.

## Scope

- Optional recording of a trace and a screenshot when a method fails
- `evidence list`, `open` and `delete`
- Optional structured logging
- `doctor [site] [--account <name>]`

## Out of scope

Video, sending evidence anywhere, recording successful calls, and recording logins.

## Interfaces changed

```ts
interface CreateApiOptions {
  // As before, plus:
  evidence?: { onFailure: boolean; keepDays?: number };   // Default off; 7 days
  logger?: (entry: LogEntry) => void;                     // Default none
}

interface LogEntry {
  time: string;
  level: "debug" | "info" | "warn" | "error";
  event: string;                // Such as "login.started" or "session.expired"
  site: string;
  account: string;
  method?: string;
  evidenceId?: string;
}
```

Errors from a recorded call are still the author's own objects. The evidence ID goes to the logger, or to standard error
if there is no logger.

## Behavior

**Evidence is Playwright data, so it is encrypted at rest** with the account's key, like sessions. See
[Data at rest](../state-and-integrations.md#data-at-rest).

- Screenshots are taken into memory and encrypted straight away.
- Playwright writes traces as readable files while recording. Set `tracesDir` to a private folder,
  `%LOCALAPPDATA%\lempuyang\tmp\<random>\`, then encrypt the result and delete the readable files.
- `evidence open` decrypts to the same kind of folder and deletes it when the viewer closes.
- A crash can leave readable files behind. The next start deletes any such folder whose process is no longer running.
- Old evidence is deleted after `keepDays`.

The README must state this brief exposure. Deleting a file doesn't guarantee that it can't be recovered from the disk.

**Logins and phone handovers are never recorded.** They run in a separate browser context, which has no tracing. A trace
of ordinary calls still contains cookies and page content.

**Calls run one at a time while evidence is on.** Playwright records a whole context, so parallel calls would end up in
each other's traces. **(designer's call)**

**Logs contain no secrets.** A log entry has only the fields above. There is no free-text field, so arguments, results,
page addresses and error messages can't slip in.

**`doctor` doesn't log in,** because that could trigger a challenge. It says when the saved session was written. It
doesn't claim that the session still works.

**MCP errors mention the evidence ID.** The assistant can pass it on to the user. No MCP tool can open evidence.

**A failure to record never hides the original error.** The caller always gets the scraper's error. The recording
problem is logged.

## Tasks

1. Check the risks below.
2. Extend the encrypted store with kinds, listing, deletion and age limits.
3. Build temporary folders with cleanup after a crash.
4. Build recording around calls.
5. Build the evidence commands.
6. Build logging and `doctor`.
7. Write the demo and README section.

## Acceptance tests

- With evidence off, a failure writes nothing.
- With evidence on, a failure stores one encrypted trace and one encrypted screenshot. A success stores nothing.
- After a failure, no file in the data folder contains the session cookie's value or known page text.
- A login failure stores no trace.
- After the viewer closes, no readable copy remains.
- After a process is killed while recording, the next start removes its folder. The folder of a running process is kept.
- If recording fails, the caller still gets the scraper's error.
- Log entries from a full run contain no password, cookie value, invoice text or address.
- `doctor` finds each of these: missing credentials, missing browser, no saved session, damaged session.

## Risks to check first

- `tracesDir` holds *every* readable trace file, with nothing written to the general temporary folder.
- The trace viewer can be started from code, and its closing noticed. It must run locally and send nothing out.
- How large traces are. AES-GCM as used here encrypts in memory, so set a size limit if they are very large.
