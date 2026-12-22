import { setTimeout as sleep } from "node:timers/promises";
import type { BrowserContext, Page } from "playwright";
import { HumanActionRequiredError, RateLimitedError } from "./errors.js";
import { captureState, cleanMessage, loginContext, loginInstance, type LoginInput } from "./login.js";
import type { StorageState } from "./site-state.js";
import type { StoredCredentials } from "./store/account.js";

const TIMEOUT_MS = 5 * 60_000;
/** How long to leave a page that only looks signed in before confirming again. */
const CONFIRM_AGAIN_MS = 15_000;

export type VisibleLoginInput = Omit<LoginInput, "credentials"> & {
  credentials: StoredCredentials | null;
  /** Time for the person, counted from when login() ends. */
  timeoutMs?: number;
  pollMs?: number;
};

const unfinished = (message: string) => new HumanActionRequiredError("challenge", message);

/** Rejects when the person closes the first page, which is theirs, or the window. */
function closedByPerson(context: BrowserContext) {
  let opened = false;
  const closed = new Promise<never>((_resolve, reject) => {
    context.once("page", (page: Page) => {
      opened = true;
      page.once("close", () => reject(unfinished("The window was closed before the login finished.")));
    });
  });
  closed.catch(() => {});
  return { closed, opened: () => opened };
}

/** Lets a person log in, after login() has done what it can. */
export async function performVisibleLogin(input: VisibleLoginInput): Promise<StorageState> {
  const { options } = input;
  const startPath = options.startPath ?? "/";
  const context: BrowserContext = await loginContext(input);
  let finished = false;
  let timer: NodeJS.Timeout | undefined;
  let human: ReturnType<typeof loginInstance>["human"] | undefined;
  // Watched from the start, since the window can be closed while the page is still being set up.
  const { closed, opened } = closedByPerson(context);
  try {
    const { page, limited } = await input.openPage(context);
    // A code is typed into the window. Asking for it elsewhere would leave login() waiting and the window unwatched.
    const prompts = input.prompts && { showApproval: input.prompts.showApproval.bind(input.prompts) };
    const login = loginInstance({ ...input, prompts }, page, context);
    human = login.human;
    const { api, given } = login;
    const whileOpen = <T>(work: Promise<T>) => Promise.race([closed, limited, work]);

    try {
      await whileOpen<unknown>(given ? api.login(page, given) : page.goto(startPath));
    } catch (error) {
      if (error instanceof RateLimitedError) throw error;
      // The person takes over. The credentials aren't submitted again.
      if (page.isClosed()) await closed;
      // Needing a person is why the window is open. Anything else may be a mistake in login().
      if (!(error instanceof HumanActionRequiredError)) {
        const why = cleanMessage(error, input.credentials, login);
        process.emitWarning(`lempuyang: login() failed, so finish it in the window. ${why}`);
      }
    }
    human.dispose();

    let navigated = false;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigated = true;
    });

    const confirm = async () => {
      const tab = await input.openPage(context);
      try {
        await whileOpen(Promise.race([tab.limited, tab.page.goto(startPath)]));
        return !(await whileOpen(api.isLoggedOut(tab.page)));
      } catch (error) {
        if (error instanceof RateLimitedError || error instanceof HumanActionRequiredError) throw error;
        return false;
      } finally {
        await tab.page.close().catch(() => {});
      }
    };

    const watch = async (): Promise<StorageState> => {
      let signedIn = 0;
      let confirmedAt: number | undefined;
      while (!finished) {
        await sleep(input.pollMs ?? 1000);
        // A check that fails, such as on an error page, counts as signed out.
        const signedOut = await api.isLoggedOut(page).catch(() => true);
        signedIn = signedOut ? 0 : signedIn + 1;
        // <dc confirm-in-second-tab>
        const worthIt = confirmedAt === undefined || navigated || Date.now() - confirmedAt >= CONFIRM_AGAIN_MS;
        if (signedIn >= 2 && worthIt && !finished) {
          navigated = false;
          if (await confirm()) return captureState(context, options);
          confirmedAt = Date.now();
          signedIn = 0;
        }
        // </dc confirm-in-second-tab>
      }
      throw unfinished("The login wasn't finished in time.");
    };

    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(unfinished("The login wasn't finished in time.")), input.timeoutMs ?? TIMEOUT_MS);
    });
    return await whileOpen(Promise.race([expired, watch()]));
  } catch (error) {
    if (error instanceof RateLimitedError || error instanceof HumanActionRequiredError) throw error;
    // A call can fail on a closed page before the close event arrives.
    if (opened()) await Promise.race([closed, sleep(1000)]);
    throw error;
  } finally {
    finished = true;
    clearTimeout(timer);
    human?.dispose();
    await context.close().catch(() => {});
  }
}
