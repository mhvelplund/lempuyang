import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { LempuyangError } from "./errors.js";

const ALGORITHMS = ["SHA1", "SHA256", "SHA512"] as const;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const MIN_SEED_BYTES = 10;

export interface TotpSeed {
  /** Base32, upper case, no padding. */
  secret: string;
  digits: number;
  period: number;
  algorithm: (typeof ALGORITHMS)[number];
}

const between = (value: unknown, low: number, high: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;

const isSecret = (value: unknown) =>
  typeof value === "string" && /^[A-Z2-7]+$/.test(value) && Math.floor((value.length * 5) / 8) >= MIN_SEED_BYTES;

export function isSeed(value: unknown): value is TotpSeed {
  if (typeof value !== "object" || value === null) return false;
  const { secret, digits, period, algorithm } = value as Partial<TotpSeed>;
  return isSecret(secret) && between(digits, 6, 8) && between(period, 5, 300) && ALGORITHMS.includes(algorithm!);
}

// No message quotes the input, which is a secret.
function invalid(reason: string): LempuyangError {
  return new LempuyangError(`That isn't a usable TOTP seed: ${reason}.`);
}

export function parseSeed(text: string): TotpSeed {
  const input = text.trim();
  let secret = input;
  let query = new URLSearchParams();
  if (/^otpauth[\w-]*:/i.test(input)) {
    const link = URL.parse(input);
    if (link?.protocol !== "otpauth:" || link.host.toLowerCase() !== "totp") {
      throw invalid("only otpauth://totp links work");
    }
    query = link.searchParams;
    secret = query.get("secret") ?? "";
  }
  const seed = {
    secret: secret.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase(),
    digits: Number(query.get("digits") ?? 6),
    period: Number(query.get("period") ?? 30),
    algorithm: (query.get("algorithm") ?? "SHA1").toUpperCase() as TotpSeed["algorithm"],
  };
  if (!isSecret(seed.secret)) throw invalid("it needs at least 16 characters, of A to Z and 2 to 7");
  if (!between(seed.digits, 6, 8)) throw invalid("digits must be 6 to 8");
  if (!between(seed.period, 5, 300)) throw invalid("the period must be 5 to 300 seconds");
  if (!ALGORITHMS.includes(seed.algorithm)) throw invalid("the algorithm must be SHA1, SHA256 or SHA512");
  return seed;
}

function decode(secret: string): Buffer {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of secret) {
    buffer = ((buffer << 5) | ALPHABET.indexOf(character)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

// <dc own-totp/>
export function codeAt(seed: TotpSeed, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac(seed.algorithm, decode(seed.secret)).update(counter).digest();
  const offset = hash[hash.length - 1]! & 0x0f;
  const value = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 10 ** seed.digits).padStart(seed.digits, "0");
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => sleep(ms),
};

const lastSteps = new Map<string, number>();

/** A code that hasn't been given out before for this account. */
export async function nextCode(accountId: string, seed: TotpSeed, clock: Clock = systemClock): Promise<string> {
  const periodMs = seed.period * 1000;
  const now = clock.now();
  // <dc one-code-per-step>
  let step = Math.floor(now / periodMs);
  if ((step + 1) * periodMs - now < 3000) step++;
  // Step numbers count periods, so those of another period can't be compared.
  const counter = JSON.stringify([accountId, seed.period]);
  step = Math.max(step, (lastSteps.get(counter) ?? -1) + 1);
  lastSteps.set(counter, step);
  // </dc one-code-per-step>
  // A timer may fire a moment early.
  for (let wait = step * periodMs - now; wait > 0; wait = step * periodMs - clock.now()) await clock.sleep(wait);
  return codeAt(seed, step);
}
