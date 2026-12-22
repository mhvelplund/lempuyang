import { HumanActionRequiredError } from "./errors.js";

export const APPROVAL_MESSAGE = "Approve this sign-in on your phone.";
const APPROVAL_MS = 2 * 60_000;
const CODE_MS = 5 * 60_000;

export interface HumanRequest {
  site: string;
  account: string;
  message: string;
  expiresAt: Date;
  /** Aborted when no answer is wanted any longer. */
  signal: AbortSignal;
}

/** What a program provides so that the user can be reached. */
export interface HumanPrompts {
  showApproval(request: HumanRequest): Promise<void>;
  /** Left out by programs that must not handle codes. */
  askForCode?(request: HumanRequest): Promise<string | null>;
}

/** What login() uses. */
export interface Human {
  /** Show a message, then wait until the page is signed in. */
  waitForApproval(message: string, options?: { timeoutMs?: number }): Promise<void>;
  askForCode(message: string): Promise<string>;
}

export interface Approval {
  expiresAt: number;
  /** Rejects if the approval couldn't be shown. Never resolves. */
  failed: Promise<never>;
  done(): void;
}

interface LoginHumanOptions {
  site: string;
  account: string;
  prompts?: HumanPrompts;
  timeoutMs?: number;
  isLoggedOut(): Promise<boolean>;
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

/** Resolves early when aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/** Carries out the requests of one login attempt. */
export class LoginHuman implements Human {
  /** Every code received, so that errors can be cleaned of them. */
  readonly codes: string[] = [];
  private approvalShown = false;
  private disposed = false;
  private readonly open = new Set<AbortController>();

  constructor(private readonly options: LoginHumanOptions) {}

  async waitForApproval(message: string, options: { timeoutMs?: number } = {}): Promise<void> {
    const controller = new AbortController();
    const approval = this.requestApproval(message, options.timeoutMs);
    this.open.add(controller);
    const signedIn = async () => {
      while (!controller.signal.aborted && Date.now() < approval.expiresAt) {
        await pause(Math.min(1000, approval.expiresAt - Date.now()), controller.signal);
        if (controller.signal.aborted) break;
        // Errors are ignored here because the page may be navigating.
        if (!(await this.options.isLoggedOut().catch(() => true))) return;
      }
      throw new HumanActionRequiredError("approval");
    };
    try {
      await Promise.race([approval.failed, signedIn()]);
    } finally {
      controller.abort();
      this.open.delete(controller);
      approval.done();
    }
  }

  /** Shows the one approval this login may show. */
  requestApproval(message: string, timeoutMs?: number): Approval {
    const { site, account, prompts } = this.options;
    // <dc one-approval-per-login/>
    if (this.disposed || this.approvalShown || !prompts) throw new HumanActionRequiredError("approval");
    this.approvalShown = true;
    const controller = new AbortController();
    this.open.add(controller);
    const expiresAt = Date.now() + (timeoutMs ?? this.options.timeoutMs ?? APPROVAL_MS);
    const request = { site, account, message, expiresAt: new Date(expiresAt), signal: controller.signal };
    // <dc prompts-not-awaited>
    const failed = new Promise<never>((_resolve, reject) => {
      Promise.resolve()
        .then(() => prompts.showApproval(request))
        .catch(() => reject(new HumanActionRequiredError("approval")));
    });
    failed.catch(() => {});
    // </dc prompts-not-awaited>
    const done = () => {
      controller.abort();
      this.open.delete(controller);
    };
    return { expiresAt, failed, done };
  }

  async askForCode(message: string): Promise<string> {
    const { site, account, prompts } = this.options;
    if (this.disposed || !prompts?.askForCode) throw new HumanActionRequiredError("code");
    const controller = new AbortController();
    const { signal } = controller;
    this.open.add(controller);
    const ms = this.options.timeoutMs ?? CODE_MS;
    const timer = setTimeout(() => controller.abort(), ms);
    const request = { site, account, message, expiresAt: new Date(Date.now() + ms), signal };
    try {
      const gaveUp = aborted(signal);
      const answer = await Promise.race([gaveUp, Promise.resolve().then(() => prompts.askForCode!(request))]);
      const code = answer?.trim();
      if (!code) throw new HumanActionRequiredError("code");
      this.codes.push(code);
      return code;
    } catch {
      // The prompt's own error may quote what was typed.
      throw new HumanActionRequiredError("code");
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.open.delete(controller);
    }
  }

  /** Aborts open requests. */
  dispose(): void {
    this.disposed = true;
    for (const controller of this.open) controller.abort();
    this.open.clear();
  }
}
