import { randomInt, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { codeAt, parseSeed } from "../../src/totp.js";

export type DemoMode = "totp" | "approval" | "sent-code" | "challenge" | "popup";
export const DEMO_SEED = "JBSWY3DPEHPK3PXP";

export interface DemoSiteOptions {
  port?: number;
  mode?: DemoMode;
  /** A Base32 seed or an otpauth:// link. */
  seed?: string;
  onCode?(code: string): void;
}

/** A sign-in that has passed the password and waits for its second step. */
interface Pending {
  code?: string;
  phone?: "waiting" | "approved" | "declined";
}

export interface PageLoad {
  method: string;
  path: string;
  at: number;
}
export interface DemoStats {
  logins: number;
  failedLogins: number;
  updates: number;
  approvalRequests: number;
  assetLoads: number;
  pageLoads: PageLoad[];
}
export interface DemoSite {
  url: string;
  port: number;
  close(): Promise<void>;
}

interface Invoice {
  id: string;
  customer: string;
  amount: number;
  lines: { description: string; amount: number }[];
}

const initialInvoices = (): Invoice[] => [
  { id: "INV-001", customer: "Northwind <Traders>", amount: 120, lines: [{ description: "Printer paper", amount: 120 }] },
  {
    id: "INV-002",
    customer: "Contoso & Sons",
    amount: 250.5,
    lines: [
      { description: "Office chairs", amount: 200.5 },
      { description: "Delivery", amount: 50 },
    ],
  },
  { id: "INV-003", customer: "Fabrikam", amount: 75, lines: [{ description: "Coffee beans", amount: 75 }] },
];

function emptyState() {
  return {
    invoices: initialInvoices(),
    sessions: new Set<string>(),
    pending: new Map<string, Pending>(),
    tickets: new Set<string>(),
    lastStep: 0,
    stats: { logins: 0, failedLogins: 0, updates: 0, approvalRequests: 0, assetLoads: 0, pageLoads: [] } as DemoStats,
    expireOnUpdate: false,
    limit: null as { status: number; retryAfter: string | null } | null,
    breakStatus: null as number | null,
  };
}

const escape = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const layout = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>` +
  `<link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"></head><body>${body}</body></html>`;

const alert = (message: string) => (message ? `<p role="alert">${escape(message)}</p>` : "");

const passwordForm = (action: string) =>
  `<form method="post" action="${action}"><label>Username <input name="username" autocomplete="username"></label>` +
  `<label>Password <input name="password" type="password"></label><button>Sign in</button></form>`;

const loginPage = (error: string, extra = "") =>
  layout("Sign in", `<h1>Sign in</h1>${alert(error)}${passwordForm("/login")}${extra}`);

const codePage = (label: string, action: string, error: string) =>
  layout(
    "Verify",
    `<h1>Verify</h1>${alert(error)}<form method="post" action="${action}">` +
      `<label>${label} <input name="code" inputmode="numeric" autocomplete="one-time-code"></label><button>Verify</button></form>`,
  );

const approvalPage = layout(
  "Approve",
  `<p>Approve this sign-in on your phone</p><script>
(async function ask() {
  const { status } = await (await fetch("/login/approve/status")).json();
  if (status === "approved") location.href = "/login/approve/done";
  else if (status === "declined") location.href = "/login?declined";
  else setTimeout(ask, 250);
})();
</script>`,
);

const challengePage = layout(
  "Challenge",
  `<h1>One more step</h1><form method="post" action="/login/challenge"><button>I am a person</button></form>`,
);

const phonePage = (waiting: string[]) =>
  layout(
    "Phone",
    `<meta http-equiv="refresh" content="2"><h1>Sign-in requests</h1>` +
      (waiting.length === 0 ? "<p>None.</p>" : "") +
      waiting
        .map(
          (id) =>
            `<form method="post" action="/__phone"><input type="hidden" name="id" value="${escape(id)}">` +
            `A sign-in is waiting. <button name="answer" value="approve">Approve</button> ` +
            `<button name="answer" value="decline">Decline</button></form>`,
        )
        .join(""),
  );

export async function startDemoSite(options: DemoSiteOptions = {}): Promise<DemoSite> {
  const { mode } = options;
  const seed = parseSeed(options.seed ?? DEMO_SEED);
  let state = emptyState();

  function send(res: http.ServerResponse, status: number, body: string, headers: http.OutgoingHttpHeaders = {}) {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
    res.end(body);
  }
  const redirect = (res: http.ServerResponse, location: string, headers: http.OutgoingHttpHeaders = {}) =>
    send(res, 302, "", { location, ...headers });

  function control(res: http.ServerResponse, url: URL) {
    const status = Number(url.searchParams.get("status"));
    switch (url.pathname) {
      case "/__test/stats":
        return send(res, 200, JSON.stringify(state.stats), { "content-type": "application/json" });
      case "/__test/reset":
        state = emptyState();
        break;
      case "/__test/expire-sessions":
        state.sessions.clear();
        break;
      case "/__test/expire-during-next-update":
        state.expireOnUpdate = true;
        break;
      case "/__test/limit-requests":
        state.limit = { status: status || 429, retryAfter: url.searchParams.get("retryAfter") };
        break;
      case "/__test/break-next":
        state.breakStatus = status || 500;
        break;
      case "/__test/foreign":
        return send(res, 200, layout("Foreign", '<script>localStorage.foreign = "1"</script>'), {
          "set-cookie": "foreign=1; Path=/",
        });
      default:
        return send(res, 404, "Not found");
    }
    send(res, 200, "ok");
  }

  const cookieOf = (req: http.IncomingMessage, name: string) =>
    new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1];

  const passwordIsRight = (form: URLSearchParams) =>
    form.get("username") === "demo" && form.get("password") === "correct-horse";

  function createSession(): http.OutgoingHttpHeaders {
    const created = randomUUID();
    state.sessions.add(created);
    state.stats.logins++;
    return { "set-cookie": `session=${created}; HttpOnly; Path=/` };
  }

  /** What follows a correct password. */
  function afterPassword(res: http.ServerResponse) {
    if (!mode || mode === "popup") return redirect(res, "/invoices", createSession());
    const id = randomUUID();
    const pending: Pending = {};
    state.pending.set(id, pending);
    let next = `/login/${mode}`;
    if (mode === "sent-code") {
      next = "/login/code";
      pending.code = String(randomInt(1_000_000)).padStart(6, "0");
      options.onCode?.(pending.code);
    } else if (mode === "approval") {
      next = "/login/approve";
      pending.phone = "waiting";
      state.stats.approvalRequests++;
    }
    redirect(res, next, { "set-cookie": `pending=${id}; HttpOnly; Path=/` });
  }

  function finish(res: http.ServerResponse, id: string) {
    state.pending.delete(id);
    redirect(res, "/invoices", createSession());
  }

  /** Accepts the current and the previous step, each at most once and never an older one. */
  function takeTotp(code: string): boolean {
    const now = Math.floor(Date.now() / (seed.period * 1000));
    const step = [now - 1, now].find((s) => s > state.lastStep && codeAt(seed, s) === code);
    if (step === undefined) return false;
    state.lastStep = step;
    return true;
  }

  /** The pages between a correct password and a session. */
  function secondStep(req: http.IncomingMessage, res: http.ServerResponse, path: string, form: URLSearchParams) {
    const id = cookieOf(req, "pending") ?? "";
    const pending = state.pending.get(id);
    if (!pending) return redirect(res, "/login");
    const posted = req.method === "POST";
    const code = form.get("code") ?? "";

    if (mode === "totp" && path === "/login/totp") {
      if (posted && takeTotp(code)) return finish(res, id);
      if (posted) state.stats.failedLogins++;
      return send(res, 200, codePage("Authenticator code", path, posted ? "That code isn't valid." : ""));
    }
    if (mode === "sent-code" && path === "/login/code") {
      if (posted && code === pending.code) return finish(res, id);
      if (posted) state.stats.failedLogins++;
      return send(res, 200, codePage("Message code", path, posted ? "That code isn't valid." : ""));
    }
    if (mode === "approval" && path === "/login/approve") return send(res, 200, approvalPage);
    if (mode === "approval" && path === "/login/approve/done" && pending.phone === "approved") return finish(res, id);
    if (mode === "challenge" && path === "/login/challenge") {
      return posted ? finish(res, id) : send(res, 200, challengePage);
    }
    redirect(res, "/login");
  }

  /** The other service of the popup mode. It is reached as "localhost", so it is another host. */
  function otherService(req: http.IncomingMessage, res: http.ServerResponse, form: URLSearchParams) {
    const posted = req.method === "POST";
    if (!posted || !passwordIsRight(form)) {
      if (posted) state.stats.failedLogins++;
      const error = posted ? "Wrong username or password." : "";
      return send(res, 200, layout("Company login", `<h1>Company login</h1>${alert(error)}${passwordForm("/sso")}`));
    }
    const ticket = randomUUID();
    state.tickets.add(ticket);
    const back = `http://127.0.0.1:${req.socket.localPort}/login/sso?ticket=${ticket}`;
    send(res, 200, layout("Company login", `<script>localStorage.idp = "1"; location.replace("${back}");</script>`), {
      "set-cookie": "idp=1; HttpOnly; Path=/",
    });
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    let text = "";
    for await (const chunk of req) text += chunk;
    const form = new URLSearchParams(text);

    if (path.startsWith("/__test/")) return control(res, url);
    if (path === "/__phone") {
      if (method === "POST") {
        const pending = state.pending.get(form.get("id") ?? "");
        if (pending?.phone === "waiting") pending.phone = form.get("answer") === "approve" ? "approved" : "declined";
        return redirect(res, "/__phone");
      }
      return send(res, 200, phonePage([...state.pending].filter(([, p]) => p.phone === "waiting").map(([id]) => id)));
    }
    if (path === "/login/approve/status") {
      const status = state.pending.get(cookieOf(req, "pending") ?? "")?.phone ?? "declined";
      return send(res, 200, JSON.stringify({ status }), { "content-type": "application/json" });
    }
    if (path === "/style.css") {
      state.stats.assetLoads++;
      res.writeHead(200, { "content-type": "text/css", "cache-control": "max-age=3600" });
      return res.end("body { font-family: serif; } td { border: 1px solid; }");
    }
    if (path === "/favicon.ico") return send(res, 404, "Not found");

    state.stats.pageLoads.push({ method, path, at: Date.now() });
    if (state.limit) {
      const { status, retryAfter } = state.limit;
      state.limit = null;
      return send(res, status, "Slow down", retryAfter === null ? {} : { "retry-after": retryAfter });
    }
    if (state.breakStatus) {
      const status = state.breakStatus;
      state.breakStatus = null;
      return send(res, status, "Broken");
    }

    const session = cookieOf(req, "session");
    const signedIn = session !== undefined && state.sessions.has(session);

    if (path === "/login") {
      const button =
        mode === "popup"
          ? `<button type="button" onclick="window.open('http://localhost:${req.socket.localPort}/sso')">Company login</button>`
          : "";
      if (method !== "POST") {
        if (signedIn) return redirect(res, "/invoices");
        return send(res, 200, loginPage(url.searchParams.has("declined") ? "The sign-in was declined." : "", button));
      }
      if (!passwordIsRight(form)) {
        state.stats.failedLogins++;
        return send(res, 200, loginPage("Wrong username or password.", button));
      }
      return afterPassword(res);
    }
    if (mode === "popup" && path === "/sso") return otherService(req, res, form);
    if (mode === "popup" && path === "/login/sso") {
      if (!state.tickets.delete(url.searchParams.get("ticket") ?? "")) return redirect(res, "/login");
      const done = `<script>if (opener) { opener.location.assign("/invoices"); close(); }</script>`;
      return send(res, 200, layout("Signed in", done), createSession());
    }
    if (path.startsWith("/login/")) return secondStep(req, res, path, form);

    if (!signedIn) return redirect(res, "/login");
    if (path === "/") return redirect(res, "/invoices");

    if (path === "/invoices") {
      const rows = state.invoices
        .map((i) => `<tr><td><a href="/invoices/${escape(i.id)}">${escape(i.id)}</a></td><td>${escape(i.customer)}</td><td>${escape(i.amount)}</td></tr>`)
        .join("");
      return send(res, 200, layout("Invoices", `<h1>Invoices</h1><table><tbody>${rows}</tbody></table>`));
    }

    const invoice = state.invoices.find((i) => path === `/invoices/${i.id}`);
    if (!invoice) return send(res, 404, "Not found");
    if (method !== "POST") {
      const lines = invoice.lines
        .map((line) => `<tr><td>${escape(line.description)}</td><td>${escape(line.amount)}</td></tr>`)
        .join("");
      return send(res, 200, layout(invoice.id,
        `<h1>${escape(invoice.id)}</h1><dl><dt>Customer</dt><dd>${escape(invoice.customer)}</dd></dl>` +
          `<table><tbody>${lines}</tbody></table>` +
          `<form method="post"><label>Amount <input name="amount" value="${escape(invoice.amount)}"></label><button>Save</button></form>`));
    }
    const amount = Number(form.get("amount") || NaN);
    if (!Number.isFinite(amount)) return send(res, 400, "Invalid amount");
    invoice.amount = amount;
    state.stats.updates++;
    if (state.expireOnUpdate) {
      state.expireOnUpdate = false;
      state.sessions.clear();
      return redirect(res, "/login");
    }
    redirect(res, "/invoices");
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
