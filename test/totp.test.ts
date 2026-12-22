import { describe, expect, test } from "vitest";
import { LempuyangError } from "../src/errors.js";
import { codeAt, isSeed, nextCode, parseSeed, type Clock, type TotpSeed } from "../src/totp.js";

function base32(bytes: Buffer): string {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return bits.match(/.{1,5}/g)!.map((five) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[parseInt(five.padEnd(5, "0"), 2)]).join("");
}

// RFC 6238, appendix B.
const ascii = (length: number) => base32(Buffer.from("1234567890".repeat(7).slice(0, length)));
const seeds = { SHA1: ascii(20), SHA256: ascii(32), SHA512: ascii(64) };
const vectors: [number, string, string, string][] = [
  [59, "94287082", "46119246", "90693936"],
  [1111111109, "07081804", "68084774", "25091201"],
  [1111111111, "14050471", "67062674", "99943326"],
  [1234567890, "89005924", "91819424", "93441116"],
  [2000000000, "69279037", "90698825", "38618901"],
  [20000000000, "65353130", "77737706", "47863826"],
];

describe("codeAt", () => {
  test.each(vectors)("gives the published codes at %i seconds", (time, sha1, sha256, sha512) => {
    const at = (algorithm: TotpSeed["algorithm"]) =>
      codeAt({ secret: seeds[algorithm], digits: 8, period: 30, algorithm }, Math.floor(time / 30));
    expect([at("SHA1"), at("SHA256"), at("SHA512")]).toEqual([sha1, sha256, sha512]);
  });
});

describe("parseSeed", () => {
  test("accepts a seed as sites show it", () => {
    expect(parseSeed("jbsw y3dp-ehpk 3pxp==")).toEqual({ secret: "JBSWY3DPEHPK3PXP", digits: 6, period: 30, algorithm: "SHA1" });
  });

  test("reads an otpauth link", () => {
    const link = "otpauth://totp/Demo:demo?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=sha256";
    expect(parseSeed(link)).toEqual({ secret: "JBSWY3DPEHPK3PXP", digits: 8, period: 60, algorithm: "SHA256" });
  });

  const link = (query: string) => `otpauth://totp/Demo:demo?secret=JBSWY3DPEHPK3PXP&${query}`;
  test.each([
    ["nothing", ""],
    ["a code instead of a seed", "123456"],
    ["a seed under 10 bytes", "JBSWY3DP"],
    ["a wrong character", "JBSWY3DPEHPK3PX!"],
    ["a link without a secret", "otpauth://totp/Demo:demo?issuer=Demo"],
    ["a counter-based link", "otpauth://hotp/Demo:demo?secret=JBSWY3DPEHPK3PXP"],
    ["an export link", "otpauth-migration://offline?data=JBSWY3DPEHPK3PXP"],
    ["too few digits", link("digits=5")],
    ["a period under 5 seconds", link("period=4")],
    ["an unknown algorithm", link("algorithm=MD5")],
  ])("refuses %s without repeating it", (_name, input) => {
    let caught: unknown;
    try {
      parseSeed(input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LempuyangError);
    const { message } = caught as Error;
    for (const secret of [input, "JBSWY3DP", "123456"]) {
      if (secret) expect(message.includes(secret)).toBe(false);
    }
  });

  test("isSeed accepts only a whole, valid seed", () => {
    const seed = parseSeed("JBSWY3DPEHPK3PXP");
    expect(isSeed(seed)).toBe(true);
    for (const damaged of [null, "x", {}, { ...seed, secret: "short" }, { ...seed, digits: "6" }, { ...seed, period: 1 }, { ...seed, algorithm: "MD5" }]) {
      expect(isSeed(damaged)).toBe(false);
    }
  });
});

describe("nextCode", () => {
  const seed = parseSeed("JBSWY3DPEHPK3PXP");
  let accounts = 0;
  const account = () => `account-${++accounts}`;

  function fakeClock(seconds: number) {
    let now = seconds * 1000;
    const clock: Clock & { seconds(): number } = {
      now: () => now,
      sleep: (ms) => {
        const until = now + ms;
        return Promise.resolve().then(() => void (now = Math.max(now, until)));
      },
      seconds: () => now / 1000,
    };
    return clock;
  }

  test("never gives one step twice", async () => {
    const clock = fakeClock(0);
    const id = account();
    expect(await nextCode(id, seed, clock)).toBe(codeAt(seed, 0));
    expect(clock.seconds()).toBe(0);
    expect(await nextCode(id, seed, clock)).toBe(codeAt(seed, 1));
    expect(clock.seconds()).toBe(30);
  });

  test("waits when less than three seconds of the step remain", async () => {
    const late = fakeClock(28);
    expect(await nextCode(account(), seed, late)).toBe(codeAt(seed, 1));
    expect(late.seconds()).toBe(30);
    const early = fakeClock(27);
    expect(await nextCode(account(), seed, early)).toBe(codeAt(seed, 0));
    expect(early.seconds()).toBe(27);
  });

  test("gives simultaneous requests different steps", async () => {
    const clock = fakeClock(0);
    const id = account();
    const codes = await Promise.all([nextCode(id, seed, clock), nextCode(id, seed, clock)]);
    expect(codes).toEqual([codeAt(seed, 0), codeAt(seed, 1)]);
  });

  test("doesn't wait for steps counted with another period", async () => {
    const clock = fakeClock(1_800_000_000);
    const id = account();
    await nextCode(id, seed, clock);
    await nextCode(id, { ...seed, period: 60 }, clock);
    expect(clock.seconds()).toBe(1_800_000_000);
  });

  test("keeps accounts apart", async () => {
    const clock = fakeClock(0);
    await nextCode(account(), seed, clock);
    await nextCode(account(), seed, clock);
    expect(clock.seconds()).toBe(0);
  });
});
