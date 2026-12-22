import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { LempuyangError } from "../errors.js";

export interface Terminal {
  ask(label: string): Promise<string>;
  askHidden(label: string): Promise<string>;
  print(line: string): void;
  printError(line: string): void;
}

function question(label: string, hidden: boolean): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(new LempuyangError("A terminal is needed to type credentials. Run this in an interactive shell."));
  }
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk, encoding);
      done();
    },
  });
  const readline = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    readline.on("SIGINT", () => {
      readline.close();
    });
    // Ctrl+C, or the end of input. Does nothing after an answer.
    readline.on("close", () => reject(new LempuyangError("Cancelled.")));
    readline.question(`${label}: `, (answer) => {
      if (hidden) process.stdout.write("\n");
      resolve(answer);
      readline.close();
    });
    muted = hidden;
  });
}

export const processTerminal: Terminal = {
  ask: (label) => question(label, false),
  askHidden: (label) => question(label, true),
  print: (line) => console.log(line),
  printError: (line) => console.error(line),
};
