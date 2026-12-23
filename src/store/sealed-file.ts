import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type Binding =
  | ({ site: string; account: string } & ({ kind: "session" } | { kind: "cache"; entry: string }))
  | { kind: "vault"; entry: string };

const MAGIC = Buffer.from("LPYG");
const VERSION = 1;
const NONCE_END = 17;
const TAG_END = 33;

// <dc binding>
const additionalData = (binding: Binding) => {
  if (binding.kind === "vault") return Buffer.from(JSON.stringify([VERSION, binding.kind, binding.entry]));
  const { site, account, kind } = binding;
  const entry = binding.kind === "cache" ? [binding.entry] : [];
  return Buffer.from(JSON.stringify([VERSION, site, account, kind, ...entry]));
};
// </dc binding>

export function seal(key: Buffer, binding: Binding, plain: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(additionalData(binding));
  const content = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), nonce, cipher.getAuthTag(), content]);
}

export function open(key: Buffer, binding: Binding, sealed: Buffer): Buffer | null {
  if (sealed.length < TAG_END || !sealed.subarray(0, 4).equals(MAGIC) || sealed[4] !== VERSION) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(5, NONCE_END), { authTagLength: 16 });
    decipher.setAAD(additionalData(binding));
    decipher.setAuthTag(sealed.subarray(NONCE_END, TAG_END));
    return Buffer.concat([decipher.update(sealed.subarray(TAG_END)), decipher.final()]);
  } catch {
    return null;
  }
}

export async function writeAtomic(file: string, data: Buffer): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, data, { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        return await rename(temporary, file);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // Windows refuses to replace a file that is being read.
        if (attempt === 5 || (code !== "EPERM" && code !== "EBUSY")) throw error;
        await sleep(50);
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
