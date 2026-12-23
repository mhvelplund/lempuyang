import path from "node:path";
import { LempuyangError } from "../errors.js";
import type { Platform } from "./index.js";
import { Keyring } from "./keyring.js";

export function windowsPlatform(service: string): Platform {
  const local = process.env["LOCALAPPDATA"];
  if (!local) throw new LempuyangError("LOCALAPPDATA isn't set.");
  const secrets = new Keyring(service, "The Windows keyring isn't available");
  return { secrets, dataRoot: path.join(local, "lempuyang") };
}
