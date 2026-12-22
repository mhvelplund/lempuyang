import type { HumanPrompts, HumanRequest } from "../human.js";

/** What the adapter knows about the phone approvals of one set of prompts. */
export interface Approvals {
  /** True while a login waits for an approval. */
  readonly waiting: boolean;
  /** Called synchronously by showApproval(). Returns "stop listening". */
  onWaiting(listener: (message: string) => void): () => void;
  /** Rejects this and every later showApproval(), which ends the login. */
  stop(): void;
}

const approvals = new WeakMap<HumanPrompts, Approvals>();

/** Prompts for a program that an assistant uses: phone approvals can be passed on, codes can't. */
export function mcpPrompts(): HumanPrompts {
  const listeners = new Set<(message: string) => void>();
  const refusals = new Set<() => void>();
  let open = 0;
  let stopped = false;
  const refusal = () => new Error("No approval is wanted: the server is stopping.");

  const prompts: HumanPrompts = {
    showApproval({ message, signal }: HumanRequest): Promise<void> {
      if (stopped) return Promise.reject(refusal());
      if (signal.aborted) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const refuse = () => reject(refusal());
        open++;
        refusals.add(refuse);
        signal.addEventListener(
          "abort",
          () => {
            open--;
            refusals.delete(refuse);
            resolve();
          },
          { once: true },
        );
        for (const listener of listeners) listener(message);
      });
    },
  };
  approvals.set(prompts, {
    get waiting() {
      return open > 0;
    },
    onWaiting(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      stopped = true;
      for (const refuse of refusals) refuse();
    },
  });
  return prompts;
}

/** Null if the prompts weren't made by mcpPrompts(). */
export function approvalsOf(prompts: HumanPrompts | undefined): Approvals | null {
  return (prompts && approvals.get(prompts)) ?? null;
}
