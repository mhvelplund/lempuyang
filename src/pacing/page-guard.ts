import type { BrowserContext, Page, Request, Response } from "playwright";
import { RateLimitedError } from "../errors.js";
import type { OpenedPage } from "../login.js";
import { retryAtFrom, type Pacer } from "./pacer.js";

interface Guard {
  opened: Promise<OpenedPage>;
  reject(error: unknown): void;
  enabled: boolean;
}

const guards = new WeakMap<Page, Guard>();
const contexts = new WeakSet<BrowserContext>();

function limitOf(response: Response): Date | null {
  if (!response.request().isNavigationRequest()) return null;
  const retryAfter = response.headers()["retry-after"];
  const status = response.status();
  return status === 429 || (status === 503 && retryAfter !== undefined) ? retryAtFrom(retryAfter, Date.now()) : null;
}

/** Safe to call twice for one page; the second call gets the same guard. */
export function guardPage(page: Page, pacer: Pacer): Promise<OpenedPage> {
  const existing = guards.get(page);
  if (existing) return existing.opened;

  let reject!: (error: unknown) => void;
  const limited = new Promise<never>((_resolve, rejectLimited) => (reject = rejectLimited));
  limited.catch(() => {});
  const guard: Guard = { opened: undefined as never, reject, enabled: false };
  guards.set(page, guard);

  page.on("response", (response) => {
    if (response.frame() !== page.mainFrame()) return;
    const retryAt = limitOf(response);
    if (!retryAt) return;
    pacer.limit(retryAt);
    reject(new RateLimitedError(retryAt, false));
  });

  guard.opened = (async () => {
    const cdp = await page.context().newCDPSession(page);
    const { frameTree } = await cdp.send("Page.getFrameTree");
    cdp.on("Fetch.requestPaused", async ({ requestId, frameId, redirectedRequestId }) => {
      try {
        if (frameId === frameTree.frame.id && !redirectedRequestId) {
          try {
            await pacer.turn();
          } catch (error) {
            reject(error);
            await cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
            return;
          }
        }
        await cdp.send("Fetch.continueRequest", { requestId });
      } catch {
        // The page has closed.
      }
    });
    // <dc pace-with-cdp-fetch/>
    await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] });
    guard.enabled = true;
    return { page, limited };
  })();
  return guard.opened;
}

// A popup's first load is seen before its page exists, so it has no frame.
function hasFrame(request: Request): boolean {
  try {
    request.frame();
    return true;
  } catch {
    return false;
  }
}

function isSubframe(request: Request): boolean {
  return hasFrame(request) && request.frame().parentFrame() !== null;
}

/** A load that no guard can pause, such as a popup's first, still spaces the next one. */
function noteUnguarded(request: Request, pacer: Pacer): void {
  if (!request.isNavigationRequest()) return;
  if (!hasFrame(request)) return pacer.loaded();
  const frame = request.frame();
  const page = frame.page();
  if (frame === page.mainFrame() && !guards.get(page)?.enabled) pacer.loaded();
}

/** Watches the pages that the framework didn't open. */
export function guardContext(context: BrowserContext, pacer: Pacer): void {
  if (contexts.has(context)) return;
  contexts.add(context);
  // <dc navigation-timeout/>
  context.setDefaultNavigationTimeout(60_000);
  context.on("request", (request) => noteUnguarded(request, pacer));
  // Limited loads whose page didn't exist yet, by URL.
  const unclaimed = new Map<string, Date>();
  context.on("response", (response) => {
    const retryAt = limitOf(response);
    // Frames aren't page loads, and often belong to other sites.
    if (!retryAt || isSubframe(response.request())) return;
    pacer.limit(retryAt);
    if (!hasFrame(response.request())) unclaimed.set(response.url(), retryAt);
  });
  context.on("page", (page) => {
    void (async () => {
      const missed = unclaimed.get(page.url());
      unclaimed.delete(page.url());
      const opened = guardPage(page, pacer);
      // <dc popup-limit/>
      const opener = await page.opener();
      const owner = opener && guards.get(opener);
      if (owner && missed) owner.reject(new RateLimitedError(missed, false));
      const { limited } = await opened;
      if (owner) limited.catch(owner.reject);
    })().catch(() => {
      // The page closed before it could be guarded.
    });
  });
}
