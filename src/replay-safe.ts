const marked = new WeakSet<Function>();

export function replaySafe(method: Function, _context: ClassMethodDecoratorContext): void {
  marked.add(method);
}

export function isReplaySafe(method: Function): boolean {
  return marked.has(method);
}
