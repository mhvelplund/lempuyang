import { question } from "./cli/prompt.js";
import { APPROVAL_MESSAGE, type HumanPrompts, type HumanRequest } from "./human.js";

export interface PromptIO {
  output: { isTTY?: boolean; write(text: string): unknown };
  question(label: string, signal: AbortSignal): Promise<string>;
}

// One terminal can take only one answer at a time, whoever asks.
let questions: Promise<unknown> = Promise.resolve();

function approvalLine({ site, expiresAt }: HumanRequest): string {
  const seconds = Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
  const left = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return `${site} wants you to approve this sign-in on your phone. Waiting... ${left} left`;
}

export function makeTerminalPrompts(io: PromptIO): HumanPrompts {
  return {
    async showApproval(request) {
      const { signal } = request;
      if (signal.aborted) return;
      if (request.message !== APPROVAL_MESSAGE) io.output.write(`${request.site}: ${request.message}\n`);
      if (!io.output.isTTY) {
        io.output.write(`${approvalLine(request)}\n`);
        return;
      }
      const show = () => io.output.write(`\r${approvalLine(request)}`);
      show();
      const timer = setInterval(show, 1000);
      timer.unref();
      signal.addEventListener("abort", () => {
        clearInterval(timer);
        io.output.write("\n");
      });
    },

    askForCode(request) {
      const answer = questions.then(async () => {
        if (request.signal.aborted) return null;
        try {
          return await io.question(`${request.site}: ${request.message}`, request.signal);
        } catch {
          return null;
        }
      });
      questions = answer;
      return answer;
    },
  };
}

/** Asks on the terminal, through stderr so as not to mix with a script's output. */
export function terminalPrompts(): HumanPrompts {
  return makeTerminalPrompts({
    output: process.stderr,
    question: (label, signal) => question(label, false, { output: process.stderr, signal }),
  });
}
