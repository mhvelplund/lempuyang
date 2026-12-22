import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { startDemoSite, type DemoSite, type DemoStats } from "../examples/demo-site/server.js";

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
    expect(await stats()).toEqual({ logins: 0, failedLogins: 0, updates: 0, assetLoads: 0, pageLoads: [] });
    expect((await get("/invoices", cookie)).headers.get("location")).toBe("/login");
    expect(await (await get("/invoices/INV-002", await signIn())).text()).not.toContain('value="5"');
  });
});
