import type { z } from "zod";
import { LempuyangError } from "../errors.js";

export interface Tool<A, S extends z.ZodObject> {
  description: string;
  effect: "reads" | "changes";
  input: S;
  call(api: A, input: z.output<S>): Promise<unknown>;
}

export type Tools<A> = Record<string, Tool<A, any>>;

/** The name of the adapter's own tool. */
export const SIGN_IN = "sign_in";

export function checkNames(tools: object): void {
  for (const name of Object.keys(tools)) {
    if (name === SIGN_IN) throw new LempuyangError(`The tool name "${SIGN_IN}" is reserved.`);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      throw new LempuyangError(`The tool name "${name}" must be 1 to 64 letters, digits, "_" or "-".`);
    }
  }
}

/** Describes an API's methods as tools. Called twice, so that only the API's type has to be written. */
export function describeTools<A>() {
  return <M extends Record<string, z.ZodObject>>(tools: { [K in keyof M]: Tool<A, M[K]> }) => {
    checkNames(tools);
    return tools;
  };
}
