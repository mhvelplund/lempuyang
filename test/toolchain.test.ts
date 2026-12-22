import { describe, expect, test } from "vitest";

const recorded = new WeakSet<Function>();
function record(method: Function, _context: ClassMethodDecoratorContext): void {
  recorded.add(method);
}

class Sample {
  @record
  greet(): string {
    return "hi";
  }
}

describe("toolchain", () => {
  test("standard decorators run in the compiled output", () => {
    expect(recorded.has(Sample.prototype.greet)).toBe(true);
    expect(new Sample().greet()).toBe("hi");
  });

  test("await using disposes", async () => {
    let disposed = false;
    {
      await using _resource = {
        async [Symbol.asyncDispose]() {
          disposed = true;
        },
      };
    }
    expect(disposed).toBe(true);
  });
});
