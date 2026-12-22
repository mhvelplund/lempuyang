import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { DEMO_SEED, startDemoSite, type DemoMode, type DemoSite, type DemoStats } from "../examples/demo-site/server.js";
import { InvoiceApiImpl } from "../examples/demo-site/invoice-api.js";
import { codeAt, parseSeed } from "../src/totp.js";
import { demoSetup } from "./helpers.js";

let site: DemoSite;
beforeEach(async () => {
  site = await startDemoSite();
});
afterEach(async () => {
  await site.close();
});

const get = (path: string, cookie = "") => fetch(site.url + path, { redirect: "manual", headers: { cookie } });
const post = (path: string, form: Record<string, string> = {}, cookie = "") =>
  fetch(site.url + path, { method: "POST", redirect: "manual", headers: { cookie }, body: new URLSearchParams(form) });
const stats = async () => (await (await get("/__test/stats")).json()) as DemoStats;

async function signIn(): Promise<string> {
  const response = await post("/login", { username: "demo", password: "correct-horse" });
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

describe("demo site", () => {
  test("a signed-out request is sent to the login page", async () => {
    const response = await get("/invoices");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/login");
  });

  test("a successful login sets a cookie without an expiry date", async () => {
    const response = await post("/login", { username: "demo", password: "correct-horse" });
    expect(response.headers.get("location")).toBe("/invoices");
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toMatch(/Expires|Max-Age/i);
    expect((await stats()).logins).toBe(1);
  });

  test("a signed-in visitor is sent from the login page to the invoices", async () => {
    const response = await get("/login", await signIn());
    expect(response.headers.get("location")).toBe("/invoices");
  });

  test("a wrong password shows the form with an alert", async () => {
    const response = await post("/login", { username: "demo", password: "wrong" });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('role="alert"');
    expect((await stats()).failedLogins).toBe(1);
  });

  test("lists exactly three invoices and loads a stylesheet", async () => {
    const html = await (await get("/invoices", await signIn())).text();
    expect([...new Set(html.match(/INV-\d{3}/g))]).toEqual(["INV-001", "INV-002", "INV-003"]);
    expect(html).toContain('href="/style.css"');
    const css = await get("/style.css");
    expect(css.headers.get("cache-control")).toBe("max-age=3600");
    expect((await stats()).assetLoads).toBe(1);
  });

  test("updates an invoice", async () => {
    const cookie = await signIn();
    const response = await post("/invoices/INV-002", { amount: "999.5" }, cookie);
    expect(response.headers.get("location")).toBe("/invoices");
    expect(await (await get("/invoices/INV-002", cookie)).text()).toContain('value="999.5"');
    expect((await stats()).updates).toBe(1);
  });

  test("expire-sessions ends the old session", async () => {
    const cookie = await signIn();
    await post("/__test/expire-sessions");
    expect((await get("/invoices", cookie)).headers.get("location")).toBe("/login");
  });

  test("expire-during-next-update accepts one update, then ends the session", async () => {
    let cookie = await signIn();
    await post("/__test/expire-during-next-update");
    const response = await post("/invoices/INV-001", { amount: "1" }, cookie);
    expect(response.headers.get("location")).toBe("/login");
    expect((await stats()).updates).toBe(1);
    cookie = await signIn();
    const next = await post("/invoices/INV-001", { amount: "2" }, cookie);
    expect(next.headers.get("location")).toBe("/invoices");
  });

  test("limit-requests limits one page load", async () => {
    await post("/__test/limit-requests?retryAfter=5");
    const limited = await get("/login");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("5");
    expect((await get("/login")).status).toBe(200);
    await post("/__test/limit-requests");
    expect((await get("/login")).headers.get("retry-after")).toBeNull();
    await post("/__test/limit-requests?status=503");
    expect((await get("/login")).status).toBe(503);
  });

  test("break-next answers the next page load with that status", async () => {
    await get("/__test/break-next?status=500");
    expect((await get("/style.css")).status).toBe(200);
    expect((await get("/login")).status).toBe(500);
    expect((await get("/login")).status).toBe(200);
  });

  test("foreign sets a cookie and local storage", async () => {
    const response = await get("/__test/foreign");
    expect(response.headers.get("set-cookie")).toContain("foreign=1");
    expect(await response.text()).toContain("localStorage.foreign");
  });

  test("records page loads, but not assets or test controls", async () => {
    await get("/login");
    await get("/style.css");
    await get("/__test/foreign");
    expect((await stats()).pageLoads.map((load) => `${load.method} ${load.path}`)).toEqual(["GET /login"]);
  });

  test("reset restores the data, the counts and ends sessions", async () => {
    const cookie = await signIn();
    await post("/invoices/INV-002", { amount: "5" }, cookie);
    await post("/__test/reset");
    expect(await stats()).toEqual({ logins: 0, failedLogins: 0, updates: 0, approvalRequests: 0, assetLoads: 0, pageLoads: [] });
    expect((await get("/invoices", cookie)).headers.get("location")).toBe("/login");
    expect(await (await get("/invoices/INV-002", await signIn())).text()).not.toContain('value="5"');
  });
});

describe("demo site modes", () => {
  const credentials = { username: "demo", password: "correct-horse" };
  const sent: string[] = [];

  async function mode(name: DemoMode, seed?: string) {
    await site.close();
    sent.length = 0;
    site = await startDemoSite({ mode: name, onCode: (code) => sent.push(code), ...(seed && { seed }) });
  }
  const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
  async function password(): Promise<{ cookie: string; next: string }> {
    const response = await post("/login", credentials);
    return { cookie: cookieOf(response), next: response.headers.get("location")! };
  }
  const currentCode = () => codeAt(parseSeed(DEMO_SEED), Math.floor(Date.now() / 30_000));
  async function answer(choice: "approve" | "decline") {
    const id = /name="id" value="([^"]+)"/.exec(await (await get("/__phone")).text())![1]!;
    await post("/__phone", { id, answer: choice });
  }
  const statusOf = async (cookie: string) =>
    ((await (await get("/login/approve/status", cookie)).json()) as { status: string }).status;

  test.each(["totp", "sent-code", "approval", "challenge"] as const)(
    "in %s mode the password alone signs nobody in",
    async (name) => {
      await mode(name);
      const { cookie, next } = await password();
      expect(cookie.startsWith("pending=")).toBe(true);
      expect(next.startsWith("/login/")).toBe(true);
      expect((await get("/invoices", cookie)).headers.get("location")).toBe("/login");
      expect((await get(next, cookie)).status).toBe(200);
      expect((await get(next)).headers.get("location")).toBe("/login");
      expect((await stats()).logins).toBe(0);
    },
  );

  async function expectSignedIn(response: Response) {
    expect(response.headers.get("location")).toBe("/invoices");
    expect((await get("/invoices", cookieOf(response))).status).toBe(200);
    expect((await stats()).logins).toBe(1);
  }

  test("an authenticator code signs in once", async () => {
    await mode("totp");
    const first = await password();
    expect(first.next).toBe("/login/totp");
    expect(await (await get(first.next, first.cookie)).text()).toContain("Authenticator code");
    const code = currentCode();
    await expectSignedIn(await post("/login/totp", { code }, first.cookie));
    const second = await password();
    const reused = await post("/login/totp", { code }, second.cookie);
    expect(await reused.text()).toContain('role="alert"');
    expect(await stats()).toMatchObject({ logins: 1, failedLogins: 1 });
  });

  test("takes its seed from a link", async () => {
    const seed = `otpauth://totp/Demo:demo?secret=${DEMO_SEED}&digits=8&period=5`;
    await mode("totp", seed);
    const { cookie } = await password();
    const code = codeAt(parseSeed(seed), Math.floor(Date.now() / 5000));
    await expectSignedIn(await post("/login/totp", { code }, cookie));
  });

  test("a sent code is checked and works once", async () => {
    await mode("sent-code");
    const { cookie, next } = await password();
    expect(next).toBe("/login/code");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\d{6}$/);
    const wrong = sent[0] === "000000" ? "111111" : "000000";
    expect(await (await post(next, { code: wrong }, cookie)).text()).toContain('role="alert"');
    expect((await stats()).failedLogins).toBe(1);
    await expectSignedIn(await post(next, { code: sent[0]! }, cookie));
    expect((await post(next, { code: sent[0]! }, cookie)).headers.get("location")).toBe("/login");
  });

  test("an approved request signs in, and is counted once", async () => {
    await mode("approval");
    const { cookie, next } = await password();
    expect(next).toBe("/login/approve");
    expect(await (await get(next, cookie)).text()).toContain("Approve this sign-in on your phone");
    await get(next, cookie);
    expect(await statusOf(cookie)).toBe("waiting");
    await answer("approve");
    expect(await statusOf(cookie)).toBe("approved");
    await expectSignedIn(await get("/login/approve/done", cookie));
    expect((await stats()).approvalRequests).toBe(1);
  });

  test("a declined request shows the login form with an alert", async () => {
    await mode("approval");
    const { cookie } = await password();
    await answer("decline");
    expect(await statusOf(cookie)).toBe("declined");
    expect(await (await get("/login?declined", cookie)).text()).toContain('role="alert"');
    expect((await get("/login/approve/done", cookie)).headers.get("location")).toBe("/login");
    expect((await stats()).logins).toBe(0);
  });

  test("the phone and the status address are no page loads and are never limited", async () => {
    await mode("approval");
    const { cookie } = await password();
    await post("/__test/limit-requests");
    expect((await get("/__phone")).status).toBe(200);
    expect(await statusOf(cookie)).toBe("waiting");
    await answer("approve");
    expect((await stats()).pageLoads.map((load) => load.path)).toEqual(["/login"]);
    expect((await get("/login")).status).toBe(429);
  });

  test("a challenge is passed by pressing the button", async () => {
    await mode("challenge");
    const { cookie, next } = await password();
    expect(await (await get(next, cookie)).text()).toContain("I am a person");
    await expectSignedIn(await post(next, {}, cookie));
  });

  test("another service signs in through a single-use ticket", async () => {
    await mode("popup");
    expect(await (await get("/login")).text()).toContain("Company login");
    expect(await (await get("/sso")).text()).toContain("Password");
    const response = await post("/sso", credentials);
    expect(response.headers.get("set-cookie")).toContain("idp=1");
    const html = await response.text();
    expect(html).toContain("localStorage.idp");
    const ticket = /\/login\/sso\?ticket=[\w-]+/.exec(html)![0];
    const landed = await get(ticket);
    expect((await get("/invoices", cookieOf(landed))).status).toBe(200);
    expect((await get(ticket)).headers.get("location")).toBe("/login");
    expect((await stats()).logins).toBe(1);
  });

  test("without that mode there is no other service", async () => {
    expect(await (await get("/login")).text()).not.toContain("Company login");
    expect((await get("/sso")).headers.get("location")).toBe("/login");
  });

  test("reset keeps the mode", async () => {
    await mode("totp");
    await post("/__test/reset");
    expect((await password()).next).toBe("/login/totp");
  });
});

describe("one invoice", () => {
  test("its page shows the customer and the lines", async () => {
    const page = await (await get("/invoices/INV-002", await signIn())).text();
    expect(page).toContain("Contoso &#38; Sons");
    expect(page).toContain("<td>Office chairs</td><td>200.5</td>");
    expect(page).toContain("<td>Delivery</td><td>50</td>");
  });

  test("getInvoice() reads it in full", async () => {
    const { api } = await demoSetup();
    expect(await (await api(InvoiceApiImpl)).getInvoice("INV-002")).toEqual({
      id: "INV-002",
      customer: "Contoso & Sons",
      amount: 250.5,
      lines: [
        { description: "Office chairs", amount: 200.5 },
        { description: "Delivery", amount: 50 },
      ],
    });
  });

  test("getInvoice() unescapes a customer, and gives null when there is no such invoice", async () => {
    const { api } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    expect((await invoices.getInvoice("INV-001"))?.customer).toBe("Northwind <Traders>");
    expect(await invoices.getInvoice("INV-999")).toBeNull();
    expect(await invoices.getInvoice("..")).toBeNull();
  });

  test("getInvoice() fails on an error page instead of making up an invoice", async () => {
    const { api, control } = await demoSetup();
    const invoices = await api(InvoiceApiImpl);
    await invoices.getInvoices();
    await control("break-next");
    await expect(invoices.getInvoice("INV-001")).rejects.toThrow("500");
  });
});
