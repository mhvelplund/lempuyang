import type { Page } from "playwright";
import { ApiBase, replaySafe, type Credentials } from "../../src/index.js";

export interface Invoice {
  id: string;
  customer: string;
  amount: number;
}

export interface InvoiceApi {
  getInvoices(): Promise<Invoice[]>;
  updateInvoice(invoice: Invoice): Promise<void>;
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

  async updateInvoice(invoice: Invoice): Promise<void> {
    const path = `/invoices/${encodeURIComponent(invoice.id)}`;
    await this.page.goto(path);
    await this.page.getByLabel("Amount").fill(String(invoice.amount));
    await this.page.getByRole("button", { name: "Save" }).click();
    // Waiting for the answer lets the framework see a login page that arrives late.
    await this.page.waitForURL((url) => url.pathname !== path);
  }
}
