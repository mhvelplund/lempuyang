import { createHmac, randomBytes, scrypt } from "node:crypto";
import { readFile, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { LempuyangError, SecretsLockedError } from "../errors.js";
import type { SecretStore } from "../platform/index.js";
import { open, seal, writeAtomic, type Binding } from "./sealed-file.js";

/** Where the unlocked key is kept. */
export interface RuntimeFolder {
  path: string;
  /** Throws if a key must not be written here. */
  check(): Promise<void>;
}

// The version byte fixes the scrypt settings, so that a changed file can't ask for weaker ones.
const MAGIC = Buffer.from("LPYV");
const VERSION = 1;
const SALT_END = 21;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

interface Header {
  salt: Buffer;
  verifier: Buffer;
}

const headerBinding = (salt: Buffer): Binding => ({ kind: "vault", entry: `header:${salt.toString("hex")}` });

const derive = (passphrase: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(passphrase.normalize("NFC"), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))),
  );

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

const orNull = (error: unknown) => {
  if (missing(error)) return null;
  throw error;
};

export class Vault implements SecretStore {
  private readonly folder: string;
  private readonly headerFile: string;
  private readonly keyFile: string;

  constructor(
    dataRoot: string,
    private readonly runtime: RuntimeFolder,
  ) {
    this.folder = path.join(dataRoot, "vault");
    this.headerFile = path.join(this.folder, "header.bin");
    // <dc vault-key-in-memory/>
    this.keyFile = path.join(runtime.path, "vault.key");
  }

  exists(): Promise<boolean> {
    return stat(this.headerFile).then(
      () => true,
      (error: unknown) => orNull(error) ?? false,
    );
  }

  /** Makes a new vault and unlocks it. */
  async create(passphrase: string): Promise<void> {
    await this.runtime.check();
    if (await this.exists()) throw new LempuyangError("There is already a vault.");
    const salt = randomBytes(16);
    const key = await derive(passphrase, salt);
    const verifier = seal(key, headerBinding(salt), Buffer.alloc(0));
    await writeAtomic(this.headerFile, Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, verifier]));
    await writeAtomic(this.keyFile, key);
  }

  /** False if the passphrase is wrong. */
  async unlock(passphrase: string): Promise<boolean> {
    await this.runtime.check();
    const header = await this.header();
    const key = await derive(passphrase, header.salt);
    if (!open(key, headerBinding(header.salt), header.verifier)) return false;
    await writeAtomic(this.keyFile, key);
    return true;
  }

  async lock(): Promise<void> {
    await unlink(this.keyFile).catch(orNull);
  }

  async get(name: string): Promise<string | null> {
    const key = await this.key();
    const file = this.entryName(key, name);
    return (await this.read(key, file))?.value ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    const key = await this.key();
    const file = this.entryName(key, name);
    const sealed = seal(key, { kind: "vault", entry: file }, Buffer.from(JSON.stringify({ name, value })));
    await writeAtomic(path.join(this.folder, file), sealed);
  }

  async delete(name: string): Promise<boolean> {
    const file = this.entryName(await this.key(), name);
    return unlink(path.join(this.folder, file)).then(
      () => true,
      (error: unknown) => orNull(error) ?? false,
    );
  }

  async list(): Promise<string[]> {
    const key = await this.key();
    const files = (await readdir(this.folder)).filter((file) => file.endsWith(".bin") && file !== "header.bin");
    const entries = await Promise.all(files.map((file) => this.read(key, file)));
    return entries.flatMap((entry) => (entry ? [entry.name] : []));
  }

  // <dc vault-file-per-secret/>
  private entryName(key: Buffer, name: string): string {
    return `${createHmac("sha256", key).update(name).digest("hex")}.bin`;
  }

  /** Null only if there is no such file. */
  private async read(key: Buffer, file: string): Promise<{ name: string; value: string } | null> {
    const sealed = await readFile(path.join(this.folder, file)).catch(orNull);
    if (!sealed) return null;
    const plain = open(key, { kind: "vault", entry: file }, sealed);
    if (!plain) throw this.unreadable(file);
    return JSON.parse(plain.toString()) as { name: string; value: string };
  }

  private async header(): Promise<Header> {
    const data = await readFile(this.headerFile).catch(orNull);
    if (!data) throw new LempuyangError("There is no vault. Run: lempuyang vault create");
    if (data.length <= SALT_END || !data.subarray(0, 4).equals(MAGIC) || data[4] !== VERSION) {
      throw this.unreadable("header.bin");
    }
    return { salt: data.subarray(5, SALT_END), verifier: data.subarray(SALT_END) };
  }

  // <dc vault-stale-key-is-locked>
  private async key(): Promise<Buffer> {
    const header = await this.header();
    const key = await readFile(this.keyFile).catch(orNull);
    if (key?.length !== 32 || !open(key, headerBinding(header.salt), header.verifier)) throw new SecretsLockedError();
    return key;
  }
  // </dc vault-stale-key-is-locked>

  private unreadable(file: string): LempuyangError {
    return new LempuyangError(`The vault file ${path.join(this.folder, file)} can't be read. It may be damaged.`);
  }
}
