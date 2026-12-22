import { createHash, randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { CredentialsMissingError, LempuyangError } from "../errors.js";
import { isSeed, type TotpSeed } from "../totp.js";
import type { Platform, SecretStore } from "../platform/index.js";
import type { StorageState } from "../site-state.js";
import { open, seal, writeAtomic, type Binding } from "./sealed-file.js";

export interface StoredCredentials {
  username: string;
  password: string;
  totp?: TotpSeed;
}

// <dc fold-case/>
const fold = (name: string) => name.toLowerCase();

const entryName = (kind: "credentials" | "key", site: string, account: string) =>
  `${kind}:${encodeURIComponent(fold(site))}:${encodeURIComponent(fold(account))}`;

/** The text of the keyring entry. */
export const serialize = ({ username, password, totp }: StoredCredentials) =>
  JSON.stringify({ username, password, totp });

export class AccountStore {
  readonly folder: string;
  private readonly secrets: SecretStore;
  private readonly binding: Binding;
  /** As used in keyring entries and additional data. */
  readonly names: { site: string; account: string };
  private readonly sessionFile: string;

  constructor(
    platform: Platform,
    readonly site: string,
    readonly account: string,
  ) {
    const id = createHash("sha256").update(JSON.stringify([fold(site), fold(account)])).digest("hex").slice(0, 32);
    this.folder = path.join(platform.dataRoot, id);
    this.secrets = platform.secrets;
    this.names = { site: fold(site), account: fold(account) };
    this.binding = { ...this.names, kind: "session" };
    this.sessionFile = path.join(this.folder, "session.bin");
  }

  async getCredentials(): Promise<StoredCredentials> {
    const stored = await this.secrets.get(entryName("credentials", this.site, this.account));
    if (stored === null) throw new CredentialsMissingError(this.site, this.account);
    try {
      const { username, password, totp } = JSON.parse(stored) as Partial<StoredCredentials>;
      if (typeof username === "string" && typeof password === "string" && (totp === undefined || isSeed(totp))) {
        return { username, password, ...(totp && { totp }) };
      }
    } catch {
      // The parser's message would quote the stored text.
    }
    throw new LempuyangError(`The stored credentials for site "${this.site}" can't be read. Set them again.`);
  }

  async setCredentials(credentials: StoredCredentials): Promise<void> {
    await this.secrets.set(entryName("credentials", this.site, this.account), serialize(credentials));
  }

  async getOrCreateKey(): Promise<Buffer> {
    const existing = await this.getKey();
    if (existing) return existing;
    const key = randomBytes(32);
    await this.secrets.set(entryName("key", this.site, this.account), key.toString("base64"));
    return key;
  }

  async loadSession(): Promise<StorageState | null> {
    const key = await this.getKey();
    if (!key) return null;
    let sealed: Buffer;
    try {
      sealed = await readFile(this.sessionFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const plain = open(key, this.binding, sealed);
    return plain ? (JSON.parse(plain.toString()) as StorageState) : null;
  }

  async saveSession(key: Buffer, state: StorageState): Promise<void> {
    await writeAtomic(this.sessionFile, seal(key, this.binding, Buffer.from(JSON.stringify(state))));
  }

  /** Whether the key is still the stored one. It isn't after the credentials were deleted or given a new user. */
  async hasKey(key: Buffer): Promise<boolean> {
    return (await this.getKey())?.equals(key) ?? false;
  }

  /** Deletes the key too, so that a running program doesn't save the old session again. */
  async deleteSession(): Promise<void> {
    await this.secrets.delete(entryName("key", this.site, this.account));
    await rm(this.sessionFile, { force: true });
  }

  async deleteAll(): Promise<boolean> {
    const existed = await this.secrets.delete(entryName("credentials", this.site, this.account));
    await this.secrets.delete(entryName("key", this.site, this.account));
    await rm(this.folder, { recursive: true, force: true, maxRetries: 5 });
    return existed;
  }

  /** The stored key, without making one. */
  async getKey(): Promise<Buffer | null> {
    const stored = await this.secrets.get(entryName("key", this.site, this.account));
    const key = stored === null ? null : Buffer.from(stored, "base64");
    return key?.length === 32 ? key : null;
  }
}

export async function listAccounts(secrets: SecretStore): Promise<{ site: string; account: string }[]> {
  const names = await secrets.list();
  return names
    .map((name) => name.split(":"))
    .filter((parts) => parts.length === 3 && parts[0] === "credentials")
    .map(([, site, account]) => ({ site: decodeURIComponent(site!), account: decodeURIComponent(account!) }))
    .sort((a, b) => a.site.localeCompare(b.site) || a.account.localeCompare(b.account));
}
