# Milestone 4: Reference implementation

## Goal

A separate project reads data from a real website using only lempuyang's public interface. It shows how the framework
meets a site that nobody involved controls, and lets an assistant search that site on the user's behalf.

The site is an **unnamed legacy site with username and password login**. It has a searchable list of entries and a page
for each entry. This file uses the word *listing* for an entry.

Everything specific to the site is kept out of this repository, in `.ignore/reference-site/`: its name, addresses, page
structure, terms and test results. Git ignores that folder. **Read `.ignore/reference-site/milestone-04.md` before
building this milestone.** If it is missing, ask for it. Don't guess which site is meant.

## Keeping it private

- Don't publish the reference project: no public repository and no npm package. Set `"private": true` in its
  `package.json`, so that npm refuses to publish it.
- This milestone can be built only by someone who has the private notes. No other milestone depends on it.
- Don't name or describe the site in this repository: not in documents, code, director's comments, tests, commit
  messages or pull requests.
- Never commit account details, saved pages or test results from a real account.
- If the framework needs a change because of this site, describe it as a general feature and test it on the demo site.

## Before running it

Check the site's terms, and record them in the private notes. A site may forbid automation and restrict accounts that use
it. The live demo is run by the account's holder, by hand, knowing this. An agent building this milestone must not sign
in to the site or run the live demo without being asked to.

## Demo

In the reference project's folder:

```text
mise install
mise run setup
mise run search -- --keywords "example" --limit 5
```

Expected: five listings are printed as JSON, with no visible browser. Running it again doesn't log in again.

Then connect the project's MCP server to Claude and ask it to find listings that match a description. Expected: Claude
uses `search_listings` and `get_listing`, and answers with links.

To show it without an account, `mise run demo-offline` does the same against local test pages.

## Scope

- The reference project: `mise.toml`, MIT `LICENSE`, tests, and a README that states the site's position on automation at
  the top
- A search method and a method for one listing, both `@replaySafe`
- A result cache in lempuyang, `@cached()`, used by both methods, to keep the load on the site low
- `cache-clear`, a `--refresh` flag and a `refresh` tool input, to read the site again
- `login()` for the username and password form, treating anything unexpected as a challenge
- `sign-in` (visible, for development), `search` and `demo-offline`
- An MCP server with two tools, both reading only

## Out of scope

Changing anything on the site, bulk collection, schedules, proxies and anything that hides automation.

## Shape of the interface

The private notes have the real names and fields.

```ts
interface ListingsApi {
  searchListings(query: { keywords: string; limit?: number }): Promise<ListingSummary[]>;
  getListing(id: string): Promise<ListingDetails>;
}
```

`limit` is 10 by default and 50 at most.

## Behavior

- **Page loads are at least two seconds apart.** Set `minPageIntervalMs` to 2000. See
  [Pacing](../design.md#pacing).
- **`limit` above 50 is refused** with an error, not silently reduced.
- **Missing data is an error.** If a required field can't be found, throw an error naming the field. Never return an
  empty string as if it were real. "No results" is returned only when the page says there are none.
- **Challenges stop everything.** `isLoggedOut()` returns `true` on login, challenge and unknown account pages, and
  `login()` throws `HumanActionRequiredError` when it sees one.
- **Page text is data.** Return it as text and never run it or treat it as instructions.
- **A listing is loaded once.** It is kept until invalidated, and a search for an hour. What is returned is cached, not
  pages or requests, so a search that asks for more results still loads them. Each result says when it was read,
  `fetchedAt`. See [data at rest](../design.md#data-at-rest).

## Tasks

1. Read the private notes and check the risks below. The account's holder does any step that needs a login.
2. Set up the project, with `"@mhvelplund/lempuyang": "file:../lempuyang"`.
3. Write small HTML test pages by hand: results, no results, a listing, login, a challenge. Copy the structure, not real
   content.
4. Build the parsing against those pages.
5. Build login detection and `login()`.
6. Build the commands, the MCP server and the README.
7. Ask the account's holder to run the live demo. Record what differed in the private notes.

## Acceptance tests

All use the local test pages, served on localhost. Tests pass the implementation class to `createApi()` with a localhost
`baseURL`, and use a shorter pause.

- Search returns the expected values, respects `limit`, and loads more results when needed.
- A page that says there are no results returns `[]`. A page with an unknown structure throws.
- One listing returns all fields, and leaves out optional ones that aren't shown.
- A challenge page causes `HumanActionRequiredError` after one attempt.
- `limit: 51` is refused.
- Repeating a search or reading a listing again loads no page, until it is invalidated.
- Tests fail if anything requests an address other than localhost.
- Both MCP tools work against the test pages, and no other tools are offered except `sign_in`.
- The project imports only from `@mhvelplund/lempuyang` and `@mhvelplund/lempuyang/mcp`, not from its internal files.

The live demo is a manual check and isn't part of `mise run test`.

## Risks to check first

- **Automatic login.** The site may refuse a username and password entered headlessly. Try it once, and stop if it refuses
  or shows a challenge.
- **Repeated headless use.** Find out how long a session lasts, and whether the site starts to challenge it. If it does,
  report it and don't work around it. The offline demo then becomes the main demo.
- **Page structure.** Confirm that the private notes still match the site.
- **`file:` dependency.** npm links the folder, so lempuyang must be built first, and both projects must use the same
  copy of Playwright. If they don't, install from `npm pack` output.
