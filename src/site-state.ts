import type { BrowserContext } from "playwright";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

type Cookie = StorageState["cookies"][number] & { partitionKey?: string };
type Origin = StorageState["origins"][number] & { indexedDB?: unknown };

function wouldBeSent(domain: string, host: string): boolean {
  if (!domain.startsWith(".")) return domain === host;
  return host === domain.slice(1) || host.endsWith(domain);
}

// Only the listed properties are copied, so nothing Playwright adds later is saved unnoticed.
const copyCookie = ({ name, value, domain, path, expires, httpOnly, secure, sameSite, partitionKey }: Cookie): Cookie => ({
  name, value, domain, path, expires, httpOnly, secure, sameSite,
  ...(partitionKey !== undefined && { partitionKey }),
});

const copyOrigin = ({ origin, localStorage, indexedDB }: Origin): Origin => ({
  origin,
  localStorage,
  ...(indexedDB !== undefined && { indexedDB }),
});

export function keepSiteState(state: StorageState, hosts: string[]): StorageState {
  const wanted = hosts.map((host) => host.toLowerCase());
  return {
    // <dc drop-other-sites>
    cookies: state.cookies.filter((c) => wanted.some((host) => wouldBeSent(c.domain, host))).map(copyCookie),
    origins: state.origins.filter((o) => wanted.includes(new URL(o.origin).hostname)).map(copyOrigin),
    // </dc drop-other-sites>
  };
}
