export class LempuyangError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

const quote = (argument: string) => (/^[\w.:-]+$/.test(argument) ? argument : `"${argument}"`);

/** What the user runs to store credentials. */
export const credentialsCommand = (site: string, account: string) =>
  `lempuyang credentials set ${quote(site)} --account ${quote(account)}`;

export class SecretsLockedError extends LempuyangError {
  constructor() {
    super("The secrets on this computer are locked. Run: lempuyang vault unlock");
  }
}

export class CredentialsMissingError extends LempuyangError {
  constructor(site: string, account: string) {
    super(`No credentials for site "${site}", account "${account}". Run: ${credentialsCommand(site, account)}`);
  }
}

export class LoginFailedError extends LempuyangError {
  readonly reason: "rejected" | "error";

  constructor(reason: "rejected" | "error", message: string) {
    super(message);
    this.reason = reason;
  }
}

export class SessionExpiredError extends LempuyangError {
  readonly mayHavePartlyCompleted: boolean;

  constructor(partly: boolean, options?: ErrorOptions) {
    super(
      partly
        ? "The session ended during a call that isn't safe to repeat. It may have partly completed."
        : "The session ended again right after logging in.",
      options,
    );
    this.mayHavePartlyCompleted = partly;
  }
}

export class RateLimitedError extends LempuyangError {
  readonly retryAt: Date;
  readonly mayHavePartlyCompleted: boolean;

  constructor(retryAt: Date, partly: boolean) {
    super(`The site asked for fewer requests. Try again after ${retryAt.toISOString()}.`);
    this.retryAt = retryAt;
    this.mayHavePartlyCompleted = partly;
  }
}

const NEEDS = {
  approval: "The site wants this sign-in approved on a phone, and it wasn't.",
  code: "The site wants a code, and none was given.",
  challenge: "The site wants something only a person can do. Call authenticate({ headed: true }) to do it.",
};

export class HumanActionRequiredError extends LempuyangError {
  readonly need: keyof typeof NEEDS;

  constructor(need: keyof typeof NEEDS, message: string = NEEDS[need]) {
    super(message);
    this.need = need;
  }
}

/** A sign-in is wanted, and only the user may start one, with `command`. */
export class ManualSignInError extends HumanActionRequiredError {
  readonly command: string;

  constructor(command: string) {
    super("challenge", `Signing in is done by hand. Run: ${command}`);
    this.command = command;
  }
}
