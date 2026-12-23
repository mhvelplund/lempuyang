import { homedir } from "node:os";
import path from "node:path";
import type { Platform } from "./index.js";
import { Keyring } from "./keyring.js";

const NO_SECRET_SERVICE =
  "No Secret Service is available. On a server, `lempuyang vault create` makes a store that needs none";

export function linuxDataRoot(env: NodeJS.ProcessEnv, home: string): string {
  const data = env["XDG_DATA_HOME"];
  // The XDG specification says to ignore a relative path.
  const base = data && path.posix.isAbsolute(data) ? data : path.posix.join(home, ".local/share");
  return path.posix.join(base, "lempuyang");
}

export function linuxPlatform(service: string): Platform {
  return { secrets: new Keyring(service, NO_SECRET_SERVICE), dataRoot: linuxDataRoot(process.env, homedir()) };
}
