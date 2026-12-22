import { RateLimitedError } from "../errors.js";

const MAX_WAIT = 30_000;
const DEFAULT_BACK_OFF = 60_000;
const MAX_DATE = 8.64e15;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Pacer {
  private earliest = 0;
  private retryAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly intervalMs: number) {}

  /** Waits for back-off and spacing, then uses up a turn. */
  turn(): Promise<void> {
    const mine = this.queue.then(async () => {
      await this.ready();
      while (this.earliest > Date.now()) {
        await sleep(this.earliest - Date.now());
        await this.ready();
      }
      this.loaded();
    });
    this.queue = mine.catch(() => {});
    return mine;
  }

  /** Waits for back-off only. */
  async ready(): Promise<void> {
    for (let left = this.retryAt - Date.now(); left > 0; left = this.retryAt - Date.now()) {
      if (left > MAX_WAIT) throw new RateLimitedError(new Date(this.retryAt), false);
      await sleep(left);
    }
  }

  /** Records a page load, so that the next turn is spaced after it. */
  loaded(): void {
    this.earliest = Math.max(this.earliest, Date.now() + this.intervalMs);
  }

  limit(retryAt: Date): void {
    this.retryAt = Math.max(this.retryAt, retryAt.getTime());
  }
}

function httpDate(header: string): number {
  // All three HTTP date forms start with a weekday and mean UTC, though asctime doesn't say so.
  // Date.parse alone accepts text such as "Try 5".
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? /.test(header)) return NaN;
  return Date.parse(header.endsWith("GMT") ? header : `${header} GMT`);
}

export function retryAtFrom(header: string | undefined, now: number): Date {
  const value = header?.trim() ?? "";
  if (/^\d+$/.test(value)) return new Date(Math.min(now + Number(value) * 1000, MAX_DATE));
  const date = httpDate(value);
  return new Date(Number.isNaN(date) ? now + DEFAULT_BACK_OFF : Math.max(date, now));
}
