import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import type { Credentials, LoginForm } from "./api-base.js";
import { LoginFailedError, RateLimitedError } from "./errors.js";

export async function headlessLogin(
  page: Page,
  credentials: Credentials,
  form: LoginForm,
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
    const deadline = Date.now() + (form.timeoutMs ?? 15_000);
    while (Date.now() < deadline) {
      // Errors are ignored here because the page may be navigating.
      if (await form.rejected?.isVisible().catch(() => false)) break;
      if (!(await isLoggedOut().catch(() => true))) return;
      // The attempt was abandoned, such as after a rate limit.
      if (page.isClosed()) break;
      await sleep(100);
    }
  } catch (error) {
    if (error instanceof RateLimitedError) throw error;
    // Falls through: the password may have been sent.
  }
  throw new LoginFailedError("rejected", "The site didn't accept the credentials.");
  // </dc after-submit>
}
