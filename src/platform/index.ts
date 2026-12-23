import { LempuyangError } from "../errors.js";
import type { Vault } from "../store/vault.js";
import { linuxPlatform } from "./linux.js";
import { windowsPlatform } from "./windows.js";

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<boolean>;
  /** Names only. Never returns secrets. */
  list(): Promise<string[]>;
}

export interface Platform {
  secrets: SecretStore;
  dataRoot: string;
  /** Only where a vault can stand in for the system's keyring. */
  vault?: Vault;
  /** What to tell the user after the vault was unlocked. */
  vaultNotice?(): Promise<string | null>;
}

export function defaultPlatform(): Platform {
  if (process.platform === "win32") return windowsPlatform("lempuyang");
  if (process.platform === "linux") return linuxPlatform("lempuyang");
  throw new LempuyangError(`lempuyang supports only Windows 11 and Linux, not "${process.platform}".`);
}
