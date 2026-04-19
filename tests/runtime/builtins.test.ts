import { describe, expect, test } from "vitest";
import { installBuiltins } from "../../src/runtime/builtins.js";

// Symbol.for("@workflow/core//registeredSteps")
const REGISTRY = Symbol.for("@workflow/core//registeredSteps");

function getRegistry(): Map<string, unknown> {
  // biome-ignore lint/suspicious/noExplicitAny: global symbol access
  return (globalThis as any)[REGISTRY];
}

describe("installBuiltins", () => {
  test("registers the three Request body builtins", () => {
    installBuiltins();
    const reg = getRegistry();
    expect(reg).toBeInstanceOf(Map);
    expect(reg.has("step//unwdk/builtins//__builtin_response_array_buffer")).toBe(true);
    expect(reg.has("step//unwdk/builtins//__builtin_response_json")).toBe(true);
    expect(reg.has("step//unwdk/builtins//__builtin_response_text")).toBe(true);
  });

  test("is idempotent — a second call doesn't reregister", () => {
    installBuiltins();
    const first = getRegistry().get("step//unwdk/builtins//__builtin_response_text");
    installBuiltins();
    const second = getRegistry().get("step//unwdk/builtins//__builtin_response_text");
    expect(second).toBe(first);
  });

  test("the text builtin delegates to Request.prototype.text()", async () => {
    installBuiltins();
    const textStep = getRegistry().get("step//unwdk/builtins//__builtin_response_text") as (
      this: Request,
    ) => Promise<string>;
    const req = new Request("http://x", { method: "POST", body: "hello" });
    const out = await textStep.call(req);
    expect(out).toBe("hello");
  });

  test("the json builtin delegates to Request.prototype.json()", async () => {
    installBuiltins();
    const jsonStep = getRegistry().get("step//unwdk/builtins//__builtin_response_json") as (
      this: Request,
    ) => Promise<unknown>;
    const req = new Request("http://x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ n: 1 }),
    });
    expect(await jsonStep.call(req)).toEqual({ n: 1 });
  });

  test("the arrayBuffer builtin delegates to Request.prototype.arrayBuffer()", async () => {
    installBuiltins();
    const abStep = getRegistry().get(
      "step//unwdk/builtins//__builtin_response_array_buffer",
    ) as (this: Request) => Promise<ArrayBuffer>;
    const req = new Request("http://x", { method: "POST", body: "raw" });
    const ab = await abStep.call(req);
    expect(ab).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(ab)).toBe("raw");
  });
});
