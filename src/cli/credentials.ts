import type { Platform } from "../platform/index.js";
import { AccountStore, listAccounts } from "../store/account.js";
import type { Terminal } from "./prompt.js";

// Windows Credential Manager holds 2,560 bytes of UTF-16.
const MAX_ENTRY_LENGTH = 1280;

export async function setCredentials(store: AccountStore, terminal: Terminal): Promise<number> {
  const username = await terminal.ask("Username");
  const password = await terminal.askHidden("Password");
  if (!username || !password) {
    terminal.printError("Username and password can't be empty.");
    return 1;
  }
  if (JSON.stringify({ username, password }).length > MAX_ENTRY_LENGTH) {
    terminal.printError("These credentials are too long for Windows Credential Manager.");
    return 1;
  }
  const previous = await store.getCredentials().catch(() => null);
  // <dc new-user-new-session/>
  if (previous?.username !== username) await store.deleteSession();
  await store.setCredentials({ username, password });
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
