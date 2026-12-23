import { stat, statfs } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { LempuyangError } from "../errors.js";
import { Vault, type RuntimeFolder } from "../store/vault.js";
import type { Platform, SecretStore } from "./index.js";
import { Keyring } from "./keyring.js";

const NO_SECRET_SERVICE =
  "No Secret Service is available. On a server, `lempuyang vault create` makes a store that needs none";
const TMPFS = 0x01021994;

export function linuxDataRoot(env: NodeJS.ProcessEnv, home: string): string {
  const data = env["XDG_DATA_HOME"];
  // The XDG specification says to ignore a relative path.
  const base = data && path.posix.isAbsolute(data) ? data : path.posix.join(home, ".local/share");
  return path.posix.join(base, "lempuyang");
}

function runtimeFolder(env: NodeJS.ProcessEnv): RuntimeFolder {
  const set = env["XDG_RUNTIME_DIR"];
  const parent = set && path.posix.isAbsolute(set) ? set : `/run/user/${process.getuid!()}`;
  return {
    path: path.posix.join(parent, "lempuyang"),
    async check() {
      let type: number;
      try {
        ({ type } = await statfs(parent));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        throw new LempuyangError(
          `There is no runtime folder "${parent}". For a user who isn't logged in, run: loginctl enable-linger`,
        );
      }
      // <dc vault-key-in-memory/>
      if (type !== TMPFS) throw new LempuyangError(`"${parent}" isn't held in memory, so no key is written there.`);
    },
  };
}

/** Linux removes the runtime folder, and with it the unlocked key, at logout unless the user lingers. */
async function lingerNotice(): Promise<string | null> {
  return stat(path.posix.join("/var/lib/systemd/linger", userInfo().username)).then(
    () => null,
    () => "The vault is locked again when you log out. To keep it unlocked, run: loginctl enable-linger",
  );
}

export function linuxPlatform(service: string): Platform {
  const dataRoot = linuxDataRoot(process.env, homedir());
  const vault = new Vault(dataRoot, runtimeFolder(process.env));
  const keyring = new Keyring(service, NO_SECRET_SERVICE);
  // Chosen for every operation, so that a running program notices a new vault.
  const store = async (): Promise<SecretStore> => ((await vault.exists()) ? vault : keyring);
  const secrets: SecretStore = {
    get: async (name) => (await store()).get(name),
    set: async (name, value) => (await store()).set(name, value),
    delete: async (name) => (await store()).delete(name),
    list: async () => (await store()).list(),
  };
  return { secrets, dataRoot, vault, vaultNotice: lingerNotice };
}
