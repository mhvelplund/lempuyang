export interface CachedOptions {
  /** Default: kept until invalidated. */
  maxAgeMs?: number;
  /** Default 1. Raise it when the result's shape or parsing changes. */
  version?: number;
}

const policies = new WeakMap<Function, CachedOptions>();

/** Keeps what the method returns. The method must also be @replaySafe. */
export function cached(options: CachedOptions = {}) {
  return (method: Function, _context: ClassMethodDecoratorContext): void => {
    policies.set(method, options);
  };
}

export function cachePolicy(method: Function): CachedOptions | undefined {
  return policies.get(method);
}
