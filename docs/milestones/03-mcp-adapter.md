# Milestone 3: MCP adapter

## Goal

An AI assistant can use a lempuyang API as a set of tools. The user asks a question in plain words, and the assistant
gets the answer from a site that has no API.

MCP (Model Context Protocol) is the common way to give assistants such as Claude access to tools. The adapter turns an
API's methods into those tools. The API class itself doesn't change.

## Demo

With the demo site running and credentials stored, print the command that adds the server to Claude Code, then run the
command it prints:

```text
mise run demo-mcp-setup
```

Ask Claude:

> Which of my invoices is the largest, and what is it for?

Expected: Claude uses `list_invoices`, then `get_invoice`, and answers correctly. No browser window appears.

Then restart the demo site with `mise run demo-site -- --approval` and ask again. Expected:

1. Claude says that the sign-in needs approval on your phone.
2. The presenter approves it on the demo site's phone page, and tells Claude to continue.
3. Claude answers the question.

Finally, ask Claude to change an invoice. Expected: it can't, because no such tool is offered.

## Scope

- `describeTools()`: descriptions and input checks for an API's methods
- `serveMcp()`: a local MCP server that talks over standard input and output
- `mcpPrompts()` and a built-in `sign_in` tool
- Read-only by default
- An MCP server for the demo site, and `getInvoice(id)` in its sample API
- A README guide for connecting Claude Code and Claude Desktop

## Out of scope

Access over a network, MCP resources and prompts, summarizing with AI, and managing credentials through the assistant.

## Interfaces added

TypeScript types don't exist at runtime, so each tool needs a description the assistant can read and a check on what it
sends:

```ts
const invoiceTools = describeTools<InvoiceApi>()({
  list_invoices: {
    description: "List all invoices with their number, customer and amount.",
    effect: "reads",
    input: z.object({}),
    call: (api) => api.getInvoices(),
  },
  get_invoice: {
    description: "Get one invoice in full, including its lines.",
    effect: "reads",
    input: z.object({ id: z.string().describe("Invoice number, such as INV-002") }),
    call: (api, { id }) => api.getInvoice(id),
  },
  update_invoice: {
    description: "Change the amount of an invoice.",
    effect: "changes",
    input: z.object({ id: z.string(), amount: z.number() }),
    call: (api, invoice) => api.updateInvoice(invoice),
  },
});

const invoices = await createApi(InvoiceApiImpl, {
  site: "demo",
  baseURL: "http://127.0.0.1:4717",
  prompts: mcpPrompts(),
});

await serveMcp(invoices, invoiceTools, {
  name: "demo-invoices",
  allowChanges: false,          // Default
  maxResultChars: 40_000,       // Default
});
```

- `effect` is required, so nobody can forget to say that a tool changes something.
- `call` connects the tool's named inputs to the method. The compiler checks both sides.
- `sign_in` is a reserved name.

These live in a separate entry point, `@mhvelplund/lempuyang/mcp`, which uses `@modelcontextprotocol/server` and Zod as optional
peer dependencies. Library users who don't import it need neither.

## Behavior

**Read-only by default.** Tools with `effect: "changes"` aren't offered unless `allowChanges` is `true`. MCP's own
read-only label is set from `effect` too, but that is only a hint to the assistant's program. Leaving the tool out is
the real protection.

**Signing in.** No tool opens a window. The adapter gives `createApi()` prompts that can pass on phone approvals but not
codes, so the author's server script uses `mcpPrompts()` as its `prompts`:

- **Phone approval needed:** the tool answers straight away that the user should approve the sign-in on their phone. It
  doesn't wait, because the assistant's program may give up on a slow tool. The login continues in the background, and
  the next tool call joins it. While it waits, tools answer that approval is still needed.
- **Approval declined or missed:** tools say so. `sign_in` starts one new attempt. Its description tells the assistant to
  ask the user first, since it can send a request to their phone.
- **Code by SMS or email needed:** tools say that the user must sign in with a program that can ask for the code. The
  assistant must not ask for it.
- **Challenge:** tools say that the user must complete it. Until [milestone 5](05-phone-handover.md), that means visible
  login from the author's own script.
- **Missing or rejected credentials:** tools name the command the user should run.
- **`RateLimitedError`:** tools say when the site can be used again, and ask the assistant not to try before then.

`sign_in` first reads the saved session again, in case the user has signed in with another program.

**The assistant never sees secrets.** Passwords, codes, cookies and session files never appear in a tool's input, result
or error. No tool can read or change credentials.

**Website text isn't trusted.** A page can contain text written to trick an assistant. Every result
starts with a short note, separate from the data, saying that what follows came from a website and isn't instructions.
This reduces the risk but doesn't remove it. Offering only reading tools limits what a successful trick could do through
lempuyang. It can't limit the assistant's other tools, and the README must say so.

**Results stay small.** Lists should return summaries, with a second tool for one full item. A result longer than
`maxResultChars` is replaced by an error asking for a narrower request. It is never cut silently.

**Errors.** The assistant gets a short, general message. The scraper's own error goes to standard error for the author,
because it may contain page content. Nothing else may be written to standard output, which carries the protocol.

**Stopping.** When the assistant's program closes the connection, finish running calls, close the browser and exit.

## Privacy

What a tool returns is sent to the assistant, and so to the company that runs it. Lempuyang encrypts data on this
computer, but it can't protect a result after returning it. The README must state this in its MCP section, before the
setup steps.

## Tasks

1. Check the risks below.
2. Build `describeTools()` with type tests.
3. Build `serveMcp()` without signing in: tools, read-only rule, limits, errors.
4. Build `mcpPrompts()`, `sign_in` and the waiting state.
5. Add `getInvoice()`, invoice lines and the MCP server to the demo.
6. Write the setup task and the README guide.
7. Run the demo with a real assistant and record what it found confusing. Improve the descriptions.

## Acceptance tests

These use an MCP client in the test, not an AI model.

- The same `InvoiceApiImpl` works directly and through MCP with no changes.
- A `call` with the wrong argument or method doesn't compile. Neither does a tool without `effect`.
- Changing tools aren't listed by default, and calling one by name is refused. With `allowChanges` they work.
- Input that doesn't match is refused without calling the method.
- An expired session is renewed without the client noticing.
- When approval is needed, a tool answers within ten seconds and one request is sent. After approval, tools work.
- After a missed approval, tools send no new request. `sign_in` sends one, even when called twice.
- A login that needs a sent code never asks the client for it.
- A challenge produces the right message. No case opens a window.
- Results start with the website note. A result over the limit returns an error.
- After a full run, no result, error or standard error output contains the password or cookie value.
- Standard output contains only protocol messages.
- Closing the connection leaves no browser running.

The conversation with Claude is a manual check.

## Risks to check first

- **Package version.** `@modelcontextprotocol/server` 2 implements a protocol version from July 2026. Confirm that the
  current Claude Code and Claude Desktop connect to it.
- **Starting it.** Assistants may start the server from another folder, without mise's `PATH`. The setup task should
  print full paths to Node and the script.
- **Several copies.** Each assistant program may start its own server, so two may log in at once. Milestone 5 solves
  this. Until then, the README recommends connecting one program at a time.
