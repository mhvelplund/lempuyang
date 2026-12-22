import path from "node:path";
import { AsyncEntry, findCredentialsAsync } from "@napi-rs/keyring";
import { LempuyangError } from "../errors.js";
import type { Platform, SecretStore } from "./index.js";

export class WindowsKeyring implements SecretStore {
  constructor(private readonly service: string) {}

  get(name: string): Promise<string | null> {
    return this.guard(async () => (await new AsyncEntry(this.service, name).getPassword()) ?? null);
  }

  set(name: string, value: string): Promise<void> {
    return this.guard(() => new AsyncEntry(this.service, name).setPassword(value));
  }

  delete(name: string): Promise<boolean> {
    return this.guard(async () => Boolean(await new AsyncEntry(this.service, name).deleteCredential()));
  }

  list(): Promise<string[]> {
    return this.guard(async () => (await findCredentialsAsync(this.service)).map((found) => found.account));
  }

  private async guard<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new LempuyangError(`The Windows keyring isn't available: ${detail}`);
    }
  }
}

export function windowsPlatform(service: string): Platform {
  const local = process.env["LOCALAPPDATA"];
  if (!local) throw new LempuyangError("LOCALAPPDATA isn't set.");
  return { secrets: new WindowsKeyring(service), dataRoot: path.join(local, "lempuyang") };
}
