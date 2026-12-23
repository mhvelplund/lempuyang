// A second example: a public practice site made for scrapers, at https://web-scraping.dev.
import type { Page } from "playwright";
import { ApiBase, replaySafe, type Credentials } from "../../src/index.js";

export interface Product {
  id: number;
  name: string;
  price: number;
}

export interface ProductPage {
  page: number;
  pages: number;
  total: number;
  products: Product[];
}

export interface ProductDetails extends Product {
  description: string;
  features: Record<string, string>;
}

export interface ProductApi {
  getAccountName(): Promise<string>;
  getProducts(page?: number): Promise<ProductPage>;
  /** Null when there is no such product. */
  getProduct(id: number): Promise<ProductDetails | null>;
}

export const productSite = {
  site: "web-scraping-dev",
  baseURL: "https://web-scraping.dev",
  startPath: "/login",
  // Its robots.txt asks for two seconds between pages.
  minPageIntervalMs: 2000,
};

export class ProductApiImpl extends ApiBase implements ProductApi {
  protected async login(page: Page, credentials: Credentials): Promise<void> {
    await this.headlessLogin(page, credentials, {
      url: "/login",
      username: page.getByLabel("Username"),
      password: page.getByLabel("Password"),
      submit: page.getByRole("button", { name: "Submit" }),
    });
  }

  // <dc signed-out-by-login-link/>
  protected async isLoggedOut(page: Page): Promise<boolean> {
    return (await page.locator('a.nav-link[href$="/login"]').count()) > 0;
  }

  @replaySafe
  async getAccountName(): Promise<string> {
    await this.open("/login");
    // Read in one go, so that a login form in its place isn't waited for.
    return this.page.evaluate(() => /Logged in as (\S+)/.exec(document.body.innerText)?.[1] ?? "");
  }

  @replaySafe
  async getProducts(page = 1): Promise<ProductPage> {
    await this.open(`/products?page=${encodeURIComponent(page)}`);
    const found = await this.page.evaluate(() => ({
      meta: document.querySelector(".paging-meta")?.textContent ?? "",
      products: Array.from(document.querySelectorAll(".row.product"), (row) => ({
        link: row.querySelector("h3 a")?.getAttribute("href") ?? "",
        name: row.querySelector("h3 a")?.textContent?.trim() ?? "",
        price: Number(row.querySelector(".price")?.textContent?.replace(/[^\d.]/g, "")),
      })),
    }));
    const [, current, total, pages] = /page\s+(\d+)\s+of\s+total\s+(\d+)\s+results\s+in\s+(\d+)/.exec(found.meta) ?? [];
    if (!pages) throw new Error("The list of products has changed.");
    const products = found.products.map(({ link, name, price }) => ({
      id: Number(/\/product\/(\d+)/.exec(link)?.[1]),
      name,
      price,
    }));
    return { page: Number(current), pages: Number(pages), total: Number(total), products };
  }

  @replaySafe
  async getProduct(id: number): Promise<ProductDetails | null> {
    if (!(await this.open(`/product/${encodeURIComponent(id)}`))) return null;
    const found = await this.page.evaluate(() => {
      const text = (within: ParentNode, selector: string) => within.querySelector(selector)?.textContent?.trim() ?? "";
      return {
        name: text(document, ".product-title"),
        price: Number(text(document, ".product-price").replace(/[^\d.]/g, "")),
        description: text(document, ".product-description"),
        features: Object.fromEntries(
          Array.from(document.querySelectorAll("tr.feature"), (row) => [
            text(row, ".feature-label"),
            text(row, ".feature-value"),
          ]),
        ),
      };
    });
    return { id, ...found };
  }

  /** False if there is no such page. */
  private async open(path: string): Promise<boolean> {
    const response = await this.page.goto(path);
    if (response?.status() === 404) return false;
    if (response && !response.ok()) throw new Error(`The site answered ${response.status()}.`);
    return true;
  }
}
