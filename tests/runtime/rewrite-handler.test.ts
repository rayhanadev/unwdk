import { describe, expect, test } from "vitest";
import { rewriteHandlerSource } from "../../src/runtime/rewrite-handler.js";

describe("rewriteHandlerSource", () => {
  test("no step.run calls → source is returned unchanged", () => {
    const src = `async ({ step }) => {
      await step.sleep("nap", "50ms");
    }`;
    expect(rewriteHandlerSource(src)).toBe(src);
  });

  test("identifier first-arg is rewritten to its string name", () => {
    const src = `async ({ step }) => {
      await step.run(doThing, 1, 2);
    }`;
    const out = rewriteHandlerSource(src);
    expect(out).toContain(`step.run("doThing", 1, 2)`);
    expect(out).not.toContain(`step.run(doThing`);
  });

  test("string literal first-arg is left alone", () => {
    const src = `async ({ step }) => {
      await step.run("already-a-string", 1);
    }`;
    expect(rewriteHandlerSource(src)).toBe(src);
  });

  test("template literal first-arg is left alone", () => {
    const src = "async ({ step }) => { await step.run(`tpl`, 1); }";
    expect(rewriteHandlerSource(src)).toBe(src);
  });

  test("multiple identifier rewrites in one handler", () => {
    const src = `async ({ step }) => {
      const a = await step.run(stepA, 1);
      const b = await step.run(stepB, a);
      return b;
    }`;
    const out = rewriteHandlerSource(src);
    expect(out).toContain(`step.run("stepA", 1)`);
    expect(out).toContain(`step.run("stepB", a)`);
  });

  test("non-identifier, non-literal first-arg throws a clear error", () => {
    const src = `async ({ step }) => {
      await step.run(obj.x, 1);
    }`;
    expect(() => rewriteHandlerSource(src)).toThrow(/MemberExpression/);
  });

  test("non-step member calls are not touched", () => {
    const src = `async ({ step }) => {
      await step.sleep("s", "1m");
      await step.waitForEvent("h", { token: "t" });
      const other = {}; other.run(fake, 1);
    }`;
    const out = rewriteHandlerSource(src);
    expect(out).toBe(src);
  });

  test("malformed source throws a parse error", () => {
    expect(() => rewriteHandlerSource("async ({ step }) => { step.run(,,,)")).toThrow(
      /failed to parse handler source/,
    );
  });

  test("step.run with no arguments is a no-op", () => {
    const src = `async ({ step }) => { step.run(); }`;
    expect(rewriteHandlerSource(src)).toBe(src);
  });

  test("computed member access `step['run']` is not considered step.run", () => {
    const src = `async ({ step }) => { step["run"](doThing); }`;
    // Our rewriter only matches non-computed MemberExpression — leave as-is.
    expect(rewriteHandlerSource(src)).toBe(src);
  });

  test("walk recurses into arrays of child nodes", () => {
    // A SequenceExpression stashes children in an array — exercises the
    // Array branch of the walker.
    const src = `async ({ step }) => { (step.run(doThing, 1), step.run(other, 2)); }`;
    const out = rewriteHandlerSource(src);
    expect(out).toContain(`"doThing"`);
    expect(out).toContain(`"other"`);
  });

  test("nested object literals don't trip the walker", () => {
    // The walker skips non-AST object children (null, plain metadata).
    const src = `async ({ step }) => {
      const opts = { nested: { shape: true } };
      await step.run(doThing, opts);
    }`;
    const out = rewriteHandlerSource(src);
    expect(out).toContain(`"doThing"`);
  });
});
