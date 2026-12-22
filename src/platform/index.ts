import { LempuyangError } from "../errors.js";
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
  if (process.platform !== "win32") {
    throw new LempuyangError(`lempuyang supports only Windows 11 so far, not "${process.platform}".`);
  }
  return windowsPlatform("lempuyang");
}
