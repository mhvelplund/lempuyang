import { LempuyangError } from "./errors.js";
import type { HumanPrompts } from "./human.js";

/** A call was given up while it still waited, so its method did not run. */
export class CallAbandonedError extends LempuyangError {
  constructor() {
    super("The call was abandoned before its method ran.");
  }
}

/** The MCP adapter's way into an object made by createApi(). Not part of the public API. */
export interface ApiControl<T> {
  site: string;
  account: string;
  prompts: HumanPrompts | undefined;
  /** Uses the saved session if it still works, and otherwise logs in. Joins a login that is already running. */
  signIn(signal: AbortSignal): Promise<void>;
  /** The same API, for one tool call. */
  scoped(signal: AbortSignal): { api: T; started(): boolean };
}

const controls = new WeakMap<object, ApiControl<any>>();

export function registerControl<T extends object>(api: T, control: ApiControl<T>): void {
  controls.set(api, control);
}

export function controlOf<T extends object>(api: T): ApiControl<T> {
  const control = controls.get(api);
  if (!control) throw new LempuyangError("This object wasn't made by createApi().");
  return control;
}

/** Follows `work`, but rejects as soon as `signal` aborts while `mayLeave` allows it. `work` itself goes on. */
export function abandonable<T>(work: () => Promise<T>, signal: AbortSignal, mayLeave: () => boolean = () => true): Promise<T> {
  if (signal.aborted) return Promise.reject(new CallAbandonedError());
  return new Promise<T>((resolve, reject) => {
    const leave = () => {
      if (mayLeave()) reject(new CallAbandonedError());
    };
    signal.addEventListener("abort", leave);
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", leave));
  });
}
