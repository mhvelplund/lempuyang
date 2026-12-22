import { createHash, createHmac } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import type { CachedOptions } from "../cached.js";
import { LempuyangError } from "../errors.js";
import type { AccountStore } from "./account.js";
import { open, seal, writeAtomic, type Binding } from "./sealed-file.js";

/** The text that stands for a value in a cache key. Only plain data has one. */
function canonical(value: unknown, within: Set<object> = new Set()): string {
  if (value === undefined) return "u";
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "object" && !within.has(value)) {
    const prototype: unknown = Object.getPrototypeOf(value);
    const array = Array.isArray(value);
    if (array || ((prototype === Object.prototype || prototype === null) && !Object.getOwnPropertySymbols(value).length)) {
      within.add(value);
      const next = (item: unknown) => canonical(item, within);
      const text = array
        ? `[${Array.from(value, next).join(",")}]`
        : `{${Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([name, item]) => `${JSON.stringify(name)}:${next(item)}`)
            .join(",")}}`;
      within.delete(value);
      return text;
    }
  }
  throw new LempuyangError(
    "A cached method's arguments must be plain data: strings, finite numbers, booleans, null, undefined, " +
      "arrays and plain objects.",
  );
}

/** Encrypted results of one account's cached methods. */
export class ResultCache {
  /** Counts invalidations, so that a result read before one isn't stored after it. */
  revision = 0;
  private readonly folder: string;
  private readonly baseURL: string;
  private changing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly account: AccountStore,
    options: { cacheDir?: string; baseURL: string },
  ) {
    const cacheDir = path.resolve(options.cacheDir ?? path.join(account.folder, "cache"));
    this.folder = path.join(cacheDir, path.basename(account.folder));
    this.baseURL = options.baseURL;
  }

  async read(name: string, args: unknown[], policy: CachedOptions): Promise<{ value: unknown } | null> {
    const text = this.keyText(name, args, policy);
    const key = await this.account.getKey();
    if (!key) return null;
    const entry = entryOf(key, text);
    const file = this.file(name, entry);
    try {
      const plain = open(key, this.binding(entry), await readFile(file));
      if (!plain) return null;
      const { storedAt, value } = deserialize(plain) as { storedAt: number; value: unknown };
      if (policy.maxAgeMs !== undefined && Date.now() - storedAt > policy.maxAgeMs) {
        await rm(file, { force: true });
        return null;
      }
      return { value };
    } catch {
      return null;
    }
  }

  /** `since` is the revision from before the result was read from the site. */
  write(
    name: string,
    args: unknown[],
    policy: CachedOptions,
    value: unknown,
    key: Buffer,
    since: number,
  ): Promise<void> {
    return this.change(async () => {
      if (since !== this.revision) return;
      const entry = entryOf(key, this.keyText(name, args, policy));
      const plain = serialize({ storedAt: Date.now(), value });
      await writeAtomic(this.file(name, entry), seal(key, this.binding(entry), plain));
    });
  }

  async remove(name?: string, args: unknown[] = [], policy: CachedOptions = {}): Promise<void> {
    const text = name !== undefined && args.length ? this.keyText(name, args, policy) : undefined;
    this.revision += 1;
    await this.change(async () => {
      let target = name === undefined ? this.folder : path.join(this.folder, methodFolder(name));
      if (text !== undefined) {
        // Without the key no entry can be read, so there is none to delete.
        const key = await this.account.getKey();
        if (!key) return;
        target = this.file(name!, entryOf(key, text));
      }
      await rm(target, { recursive: true, force: true, maxRetries: 5 });
    });
  }

  // <dc one-change-at-a-time/>
  private change(work: () => Promise<void>): Promise<void> {
    const done = this.changing.then(work);
    this.changing = done.catch(() => {});
    return done;
  }

  private keyText(name: string, args: unknown[], policy: CachedOptions): string {
    return canonical([name, policy.version ?? 1, this.baseURL, args]);
  }

  private file(name: string, entry: string): string {
    return path.join(this.folder, methodFolder(name), `${entry}.bin`);
  }

  private binding(entry: string): Binding {
    const { site, account } = this.account.names;
    return { site, account, kind: "cache", entry };
  }
}

const methodFolder = (name: string) => createHash("sha256").update(name).digest("hex").slice(0, 16);

// <dc cache-entry-names/>
const entryOf = (key: Buffer, text: string) => createHmac("sha256", key).update(text).digest("hex");
