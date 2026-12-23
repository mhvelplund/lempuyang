import { AsyncEntry, findCredentialsAsync } from "@napi-rs/keyring";
import { LempuyangError } from "../errors.js";
import type { SecretStore } from "./index.js";

// <dc secret-service-only/>
const PINNED = { linux: { store: "secret-service" } } as const;

export class Keyring implements SecretStore {
  /** `unavailable` starts the message of every error. */
  constructor(
    private readonly service: string,
    private readonly unavailable: string,
  ) {}

  get(name: string): Promise<string | null> {
    return this.guard(async () => (await this.entry(name).getPassword()) ?? null);
  }

  set(name: string, value: string): Promise<void> {
    return this.guard(() => this.entry(name).setPassword(value));
  }

  delete(name: string): Promise<boolean> {
    return this.guard(async () => Boolean(await this.entry(name).deleteCredential()));
  }

  list(): Promise<string[]> {
    return this.guard(async () => (await findCredentialsAsync(this.service)).map((found) => found.account));
  }

  private entry(name: string): AsyncEntry {
    return new AsyncEntry(this.service, name, PINNED);
  }

  private async guard<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new LempuyangError(`${this.unavailable}: ${detail}`);
    }
  }
}
