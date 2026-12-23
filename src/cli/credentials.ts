import type { Platform } from "../platform/index.js";
import { AccountStore, listAccounts, serialize, type StoredCredentials } from "../store/account.js";
import { parseSeed } from "../totp.js";
import type { Terminal } from "./prompt.js";

// Windows Credential Manager holds 2,560 bytes of UTF-16. The same limit everywhere keeps credentials portable.
const MAX_ENTRY_LENGTH = 1280;

export async function setCredentials(store: AccountStore, terminal: Terminal): Promise<number> {
  const username = await terminal.ask("Username");
  const password = await terminal.askHidden("Password");
  if (!username || !password) {
    terminal.printError("Username and password can't be empty.");
    return 1;
  }
  const previous = await store.getCredentials().catch(() => null);
  const kept = previous?.username === username ? previous.totp : undefined;
  const answer = (
    await terminal.askHidden(
      kept ? "TOTP seed (Enter keeps the stored one, - removes it)" : "TOTP seed (optional, press Enter to skip)",
    )
  ).trim();
  let totp: StoredCredentials["totp"];
  try {
    if (answer === "") totp = kept;
    else if (!kept || answer !== "-") totp = parseSeed(answer);
  } catch (error) {
    terminal.printError(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const credentials = { username, password, ...(totp && { totp }) };
  if (serialize(credentials).length > MAX_ENTRY_LENGTH) {
    terminal.printError("These credentials are too long for the keyring.");
    return 1;
  }
  // <dc new-user-new-session/>
  if (previous?.username !== username) await store.deleteSession();
  await store.setCredentials(credentials);
  if (previous?.totp && !totp) terminal.print("Removed the stored TOTP seed.");
  terminal.print(`Stored credentials for ${store.site}, account ${store.account}.`);
  return 0;
}

export async function listCredentials(platform: Platform, terminal: Terminal): Promise<number> {
  for (const { site, account } of await listAccounts(platform.secrets)) terminal.print(`${site}  ${account}`);
  return 0;
}

export async function deleteCredentials(store: AccountStore, terminal: Terminal): Promise<number> {
  if (!(await store.deleteAll())) {
    terminal.printError(`No credentials for ${store.site}, account ${store.account}.`);
    return 1;
  }
  terminal.print(`Deleted credentials for ${store.site}, account ${store.account}.`);
  return 0;
}
