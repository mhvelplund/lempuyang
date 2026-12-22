import { ApiBase, bindInstance } from "./api-base.js";
import type { CreateApiOptions } from "./create-api.js";
import { RateLimitedError, SessionExpiredError } from "./errors.js";
import type { ApiInternals } from "./login.js";
import { isReplaySafe } from "./replay-safe.js";
import { abandonable, CallAbandonedError } from "./scoped.js";
import type { Lease, SessionManager } from "./session.js";

type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };

type Attempt =
  | { result: "signed-in"; outcome: Outcome }
  | { result: "signed-out-before" }
  | { result: "signed-out-after"; outcome: Outcome };

/** Lets a caller give up on a call that is still waiting. */
export interface CallControl {
  signal: AbortSignal;
  /** Called when a method that isn't replay-safe begins. */
  onStart(): void;
}

async function settle(work: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error };
  }
}

export async function runCall(
  session: SessionManager,
  implementation: new () => ApiBase,
  options: CreateApiOptions,
  name: string,
  args: unknown[],
  control?: CallControl,
  /** Told the key of the session that produced the returned value. */
  onKey?: (key: Buffer) => void,
): Promise<unknown> {
  const safe = isReplaySafe((implementation.prototype as any)[name]);
  let started = false;
  /** From the method's start until the call ends or has to wait again. */
  let committed = false;
  const stopIfAbandoned = () => {
    if (control?.signal.aborted) throw new CallAbandonedError();
  };

  async function attempt(lease: Lease, check: boolean): Promise<Attempt> {
    const { page, limited } = await session.openPage(lease.context);
    const unlessLimited = <T>(work: Promise<T>) => Promise.race([limited, work]);
    try {
      const instance = new implementation();
      bindInstance(instance, { page, context: lease.context, waitForTurn: () => session.waitForTurn() });
      const api = instance as unknown as ApiInternals;

      // <dc check-before-unsafe>
      if (check) {
        await unlessLimited(page.goto(options.startPath ?? "/"));
        if (await unlessLimited(api.isLoggedOut(page))) return { result: "signed-out-before" };
      }
      // </dc check-before-unsafe>

      // <dc abandon-only-while-waiting>
      // No await between this check and the method.
      stopIfAbandoned();
      committed = true;
      // </dc abandon-only-while-waiting>
      started = !safe;
      if (started) control?.onStart();
      const outcome = await settle(() => unlessLimited((instance as any)[name](...args)));
      // Also catches a method that swallowed the failed load.
      await unlessLimited(Promise.resolve());
      // <dc check-after-success>
      let signedOut: boolean;
      try {
        signedOut = await unlessLimited(api.isLoggedOut(page));
      } catch (error) {
        throw outcome.ok ? error : outcome.error;
      }
      // </dc check-after-success>
      if (signedOut) return { result: "signed-out-after", outcome };
      await session.save(lease);
      return { result: "signed-in", outcome };
    } finally {
      await page.close().catch(() => {});
    }
  }

  async function sequence(): Promise<unknown> {
    let checked = false;
    let repeated = false;
    for (;;) {
      stopIfAbandoned();
      const lease = await session.acquire();
      let done: Attempt;
      try {
        done = await attempt(lease, !safe && !lease.freshLogin && !checked);
      } finally {
        await lease.release();
      }

      if (done.result === "signed-in") {
        if (!done.outcome.ok) throw done.outcome.error;
        onKey?.(lease.key);
        return done.outcome.value;
      }
      if (done.result === "signed-out-before") {
        checked = true;
        stopIfAbandoned();
        await session.loginAfter(lease.generation);
        continue;
      }
      if (!safe) {
        session.markExpired(lease.generation);
        throw new SessionExpiredError(true, done.outcome.ok ? undefined : { cause: done.outcome.error });
      }
      if (repeated) throw new SessionExpiredError(false);
      repeated = true;
      committed = false;
      stopIfAbandoned();
      await session.loginAfter(lease.generation);
    }
  }

  async function whole(): Promise<unknown> {
    await session.ready();
    try {
      return await sequence();
    } catch (error) {
      if (started && error instanceof RateLimitedError && !error.mayHavePartlyCompleted) {
        throw new RateLimitedError(error.retryAt, true);
      }
      throw error;
    }
  }

  return control ? abandonable(whole, control.signal, () => !committed) : whole();
}
