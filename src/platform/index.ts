import { LempuyangError } from "../errors.js";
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
}

export function defaultPlatform(): Platform {
  if (process.platform === "win32") return windowsPlatform("lempuyang");
  if (process.platform === "linux") return linuxPlatform("lempuyang");
  throw new LempuyangError(`lempuyang supports only Windows 11 and Linux, not "${process.platform}".`);
}
