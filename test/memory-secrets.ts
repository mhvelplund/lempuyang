import type { SecretStore } from "../src/platform/index.js";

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
