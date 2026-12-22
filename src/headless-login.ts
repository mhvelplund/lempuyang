import { setTimeout as sleep } from "node:timers/promises";
import type { Locator, Page } from "playwright";
import type { CodeField, Credentials, LoginForm } from "./api-base.js";
import { HumanActionRequiredError, LoginFailedError, RateLimitedError } from "./errors.js";
import { APPROVAL_MESSAGE, type Approval, type LoginHuman } from "./human.js";

// Errors are ignored here because the page may be navigating.
const visible = async (locator: Locator | undefined) =>
  (await locator?.isVisible().catch(() => false)) ?? false;

async function enter(field: CodeField, code: string): Promise<void> {
  await field.code.fill(code);
  // Some sites send the code themselves, and the button or field is then gone. What the site shows next decides.
  const press = field.submit ? field.submit.click({ timeout: 2000 }) : field.code.press("Enter", { timeout: 2000 });
  await press.catch(() => {});
}

/** Reacts to what the site shows after the password, until it is signed in. */
async function afterPassword(
  page: Page,
  credentials: Credentials,
  form: LoginForm,
  human: LoginHuman,
  isLoggedOut: () => Promise<boolean>,
): Promise<void> {
  const timeout = form.timeoutMs ?? 15_000;
  let deadline = Date.now() + timeout;
  let approval: Approval | undefined;
  // <dc handle-each-step-once>
  const handled = new Set<"totp" | "sentCode" | "approval">();
  const answerWith = async (step: "totp" | "sentCode", field: CodeField, code: () => Promise<string>) => {
    handled.add(step);
    await enter(field, await code());
    approval?.done();
    approval = undefined;
    deadline = Date.now() + timeout;
  };
  // </dc handle-each-step-once>
  try {
    while (Date.now() < deadline) {
      // The attempt was abandoned, such as after a rate limit.
      if (page.isClosed()) throw rejected();
      if (await visible(form.rejected)) {
        if (approval) throw new HumanActionRequiredError("approval");
        throw rejected();
      }
      if (!(await isLoggedOut().catch(() => true))) return;
      if (await visible(form.challenge)) throw new HumanActionRequiredError("challenge");
      if (form.totp && !handled.has("totp") && (await visible(form.totp.code))) {
        const { totp } = credentials;
        if (!totp) throw new HumanActionRequiredError("code", "The site wants an authenticator code, and no seed is stored.");
        await answerWith("totp", form.totp, totp);
      } else if (form.sentCode && !handled.has("sentCode") && (await visible(form.sentCode.code))) {
        await answerWith("sentCode", form.sentCode, () => human.askForCode("Type the code that the site sent you"));
      } else if (!handled.has("approval") && (await visible(form.approval))) {
        handled.add("approval");
        approval = human.requestApproval(APPROVAL_MESSAGE);
        deadline = approval.expiresAt;
      }
      await (approval ? Promise.race([approval.failed, sleep(1000)]) : sleep(100));
    }
    if (approval) throw new HumanActionRequiredError("approval");
    throw rejected();
  } finally {
    approval?.done();
  }
}

const rejected = () => new LoginFailedError("rejected", "The site didn't accept the credentials.");

export async function headlessLogin(
  page: Page,
  credentials: Credentials,
  form: LoginForm,
  human: LoginHuman,
  isLoggedOut: () => Promise<boolean>,
): Promise<void> {
  await page.goto(form.url);
  if (!(await isLoggedOut())) return;
  await form.username.fill(credentials.username);
  await form.next?.click();
  await form.password.fill(credentials.password);
  // <dc after-submit>
  // A trial click reports a changed form before anything is sent.
  await form.submit.click({ trial: true });
  try {
    await form.submit.click();
    await afterPassword(page, credentials, form, human, isLoggedOut);
  } catch (error) {
    if (error instanceof RateLimitedError || error instanceof HumanActionRequiredError) throw error;
    // The password may have been sent.
    throw rejected();
  }
  // </dc after-submit>
}
