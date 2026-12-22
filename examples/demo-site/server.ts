import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface PageLoad {
  method: string;
  path: string;
  at: number;
}
export interface DemoStats {
  logins: number;
  failedLogins: number;
  updates: number;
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
}

const initialInvoices = (): Invoice[] => [
  { id: "INV-001", customer: "Northwind <Traders>", amount: 120 },
  { id: "INV-002", customer: "Contoso & Sons", amount: 250.5 },
  { id: "INV-003", customer: "Fabrikam", amount: 75 },
];

function emptyState() {
  return {
    invoices: initialInvoices(),
    sessions: new Set<string>(),
    stats: { logins: 0, failedLogins: 0, updates: 0, assetLoads: 0, pageLoads: [] } as DemoStats,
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

const loginPage = (error: boolean) =>
  layout(
    "Sign in",
    `<h1>Sign in</h1>${error ? '<p role="alert">Wrong username or password.</p>' : ""}` +
      `<form method="post" action="/login"><label>Username <input name="username" autocomplete="username"></label>` +
      `<label>Password <input name="password" type="password"></label><button>Sign in</button></form>`,
  );

export async function startDemoSite(options: { port?: number } = {}): Promise<DemoSite> {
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

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    let text = "";
    for await (const chunk of req) text += chunk;
    const form = new URLSearchParams(text);

    if (path.startsWith("/__test/")) return control(res, url);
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

    const session = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const signedIn = session !== undefined && state.sessions.has(session);

    if (path === "/login") {
      if (method !== "POST") return signedIn ? redirect(res, "/invoices") : send(res, 200, loginPage(false));
      if (form.get("username") !== "demo" || form.get("password") !== "correct-horse") {
        state.stats.failedLogins++;
        return send(res, 200, loginPage(true));
      }
      const created = randomUUID();
      state.sessions.add(created);
      state.stats.logins++;
      return redirect(res, "/invoices", { "set-cookie": `session=${created}; HttpOnly; Path=/` });
    }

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
      return send(res, 200, layout(invoice.id,
        `<h1>${escape(invoice.id)}</h1><form method="post"><label>Amount <input name="amount" value="${escape(invoice.amount)}"></label><button>Save</button></form>`));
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
