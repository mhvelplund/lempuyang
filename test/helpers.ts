import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { startDemoSite, type DemoStats } from "../examples/demo-site/server.js";
import type { ApiBase } from "../src/api-base.js";
import { createApiWith, type CreateApiOptions } from "../src/create-api.js";
import type { Platform, SecretStore } from "../src/platform/index.js";
import { AccountStore } from "../src/store/account.js";

export class MemorySecrets implements SecretStore {
  unavailable = false;
  private readonly values = new Map<string, string>();

  private check(): void {
    if (this.unavailable) throw new Error("keyring unavailable (test)");
  }
  async get(name: string) {
    this.check();
    return this.values.get(name) ?? null;
  }
  async set(name: string, value: string) {
    this.check();
    this.values.set(name, value);
  }
  async delete(name: string) {
    this.check();
    return this.values.delete(name);
  }
  async list() {
    this.check();
    return [...this.values.keys()];
  }
}

export async function testPlatform(): Promise<Platform & { secrets: MemorySecrets }> {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "lempuyang-test-"));
  onTestFinished(() => rm(dataRoot, { recursive: true, force: true, maxRetries: 5 }));
  return { secrets: new MemorySecrets(), dataRoot };
}

export const demoCredentials = { username: "demo", password: "correct-horse" };

/** A demo site and a platform that already holds its credentials. */
export async function demoSetup() {
  const site = await startDemoSite();
  onTestFinished(() => site.close());
  const platform = await testPlatform();
  const account = new AccountStore(platform, "demo", "default");
  await account.setCredentials(demoCredentials);
  const stats = async () => (await (await fetch(`${site.url}/__test/stats`)).json()) as DemoStats;
  const control = async (what: string) => {
    await fetch(`${site.url}/__test/${what}`, { method: "POST" });
  };
  async function api<T extends ApiBase>(implementation: new () => T, options: Partial<CreateApiOptions> = {}) {
    const made = await createApiWith(
      implementation,
      { site: "demo", baseURL: site.url, startPath: "/invoices", minPageIntervalMs: 0, ...options },
      platform,
    );
    // Registered last, so it runs before the site and the data folder are removed.
    onTestFinished(() => made.close());
    return made;
  }
  return { site, platform, account, stats, control, api };
}
