import type { Page } from "playwright";
import { ApiBase, replaySafe, type Credentials } from "../../src/index.js";

export interface Invoice {
  id: string;
  customer: string;
  amount: number;
}

export interface InvoiceLine {
  description: string;
  amount: number;
}

export interface InvoiceDetails extends Invoice {
  lines: InvoiceLine[];
}

export interface InvoiceApi {
  getInvoices(): Promise<Invoice[]>;
  /** Null when there is no such invoice. */
  getInvoice(id: string): Promise<InvoiceDetails | null>;
  updateInvoice(invoice: Pick<Invoice, "id" | "amount">): Promise<void>;
}

export class InvoiceApiImpl extends ApiBase implements InvoiceApi {
  protected async login(page: Page, credentials: Credentials): Promise<void> {
    await this.headlessLogin(page, credentials, {
      url: "/login",
      username: page.getByLabel("Username"),
      password: page.getByLabel("Password"),
      submit: page.getByRole("button", { name: "Sign in" }),
      rejected: page.getByRole("alert"),
      totp: { code: page.getByLabel("Authenticator code"), submit: page.getByRole("button", { name: "Verify" }) },
      sentCode: { code: page.getByLabel("Message code"), submit: page.getByRole("button", { name: "Verify" }) },
      approval: page.getByText("Approve this sign-in on your phone"),
      challenge: page.getByRole("button", { name: "I am a person" }),
    });
  }

  protected async isLoggedOut(page: Page): Promise<boolean> {
    return new URL(page.url()).pathname.startsWith("/login");
  }

  @replaySafe
  async getInvoices(): Promise<Invoice[]> {
    await this.page.goto("/invoices");
    return this.page.locator("tbody tr").evaluateAll((rows) =>
      rows.map((row) => {
        const [id, customer, amount] = Array.from(row.children, (cell) => cell.textContent ?? "");
        return { id: id!, customer: customer!, amount: Number(amount) };
      }),
    );
  }

  @replaySafe
  async getInvoice(id: string): Promise<InvoiceDetails | null> {
    // These would open another page of the site.
    if (["", ".", ".."].includes(id)) return null;
    const response = await this.page.goto(`/invoices/${encodeURIComponent(id)}`);
    if (response?.status() === 404) return null;
    if (response && !response.ok()) throw new Error(`The site answered ${response.status()}.`);
    // Read in one go, so that a login page in its place isn't waited for.
    const found = await this.page.evaluate(() => ({
      customer: document.querySelector("dd")?.textContent ?? "",
      amount: Number(document.querySelector<HTMLInputElement>("input[name=amount]")?.value),
      lines: Array.from(document.querySelectorAll("tbody tr"), (row) => ({
        description: row.children[0]?.textContent ?? "",
        amount: Number(row.children[1]?.textContent),
      })),
    }));
    return { id, ...found };
  }

  async updateInvoice(invoice: Pick<Invoice, "id" | "amount">): Promise<void> {
    const path = `/invoices/${encodeURIComponent(invoice.id)}`;
    await this.page.goto(path);
    await this.page.getByLabel("Amount").fill(String(invoice.amount));
    await this.page.getByRole("button", { name: "Save" }).click();
    // Waiting for the answer lets the framework see a login page that arrives late.
    await this.page.waitForURL((url) => url.pathname !== path);
  }
}
