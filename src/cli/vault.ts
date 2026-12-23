import type { Platform } from "../platform/index.js";
import type { Terminal } from "./prompt.js";

const MIN_LENGTH = 12;

export type VaultCommand = "create" | "unlock" | "lock";

export async function vaultCommand(command: VaultCommand, platform: Platform, terminal: Terminal): Promise<number> {
  const { vault } = platform;
  const fail = (message: string) => {
    terminal.printError(message);
    return 1;
  };
  if (!vault) return fail("This computer's own keyring is used, so there is no vault.");

  const exists = await vault.exists();
  if (!exists && command !== "create") return fail("There is no vault. Run: lempuyang vault create");
  if (command === "lock") {
    await vault.lock();
    terminal.print("Locked the vault.");
    return 0;
  }

  if (command === "create") {
    if (exists) return fail("There is already a vault.");
    const passphrase = await terminal.askHidden("Passphrase");
    const repeated = await terminal.askHidden("Repeat the passphrase");
    if (passphrase.normalize("NFC") !== repeated.normalize("NFC")) return fail("The passphrases differ.");
    if ([...passphrase.normalize("NFC")].length < MIN_LENGTH) return fail(`Use at least ${MIN_LENGTH} characters.`);
    await vault.create(passphrase);
    terminal.print("Created the vault and unlocked it.");
    terminal.print("A forgotten passphrase can't be recovered.");
    terminal.print("Anything stored in the desktop's keyring is no longer used.");
  } else {
    if (!(await vault.unlock(await terminal.askHidden("Passphrase")))) return fail("Wrong passphrase.");
    terminal.print("Unlocked the vault.");
  }
  const notice = await platform.vaultNotice?.();
  if (notice) terminal.print(notice);
  return 0;
}
