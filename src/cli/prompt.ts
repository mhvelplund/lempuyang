import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { LempuyangError } from "../errors.js";

export interface Terminal {
  ask(label: string): Promise<string>;
  askHidden(label: string): Promise<string>;
  print(line: string): void;
  printError(line: string): void;
}

export function question(
  label: string,
  hidden: boolean,
  { output: target = process.stdout, signal }: { output?: NodeJS.WriteStream; signal?: AbortSignal } = {},
): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(new LempuyangError("A terminal is needed to type this. Run this in an interactive shell."));
  }
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) target.write(chunk, encoding);
      done();
    },
  });
  const readline = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    readline.on("SIGINT", () => {
      readline.close();
    });
    let answered = false;
    const abort = () => readline.close();
    signal?.addEventListener("abort", abort, { once: true });
    // Ctrl+C, the end of input, or an abort. Does nothing after an answer.
    readline.on("close", () => {
      signal?.removeEventListener("abort", abort);
      // Whatever is printed next starts on its own line.
      if (!answered && signal) target.write("\n");
      reject(new LempuyangError("Cancelled."));
    });
    readline.question(`${label}: `, (answer) => {
      answered = true;
      if (hidden) target.write("\n");
      resolve(answer);
      readline.close();
    });
    muted = hidden;
    if (signal?.aborted) abort();
  });
}

export const processTerminal: Terminal = {
  ask: (label) => question(label, false),
  askHidden: (label) => question(label, true),
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
};
