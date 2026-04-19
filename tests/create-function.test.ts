import { beforeEach, describe, expect, test } from "vitest";
import {
  __clearRegistry,
  buildWorkflowBundle,
  createFunction,
  defineStep,
  getUnwdkFunction,
  listUnwdkFunctions,
  registerUnwdkFunction,
  STEP_ID_PREFIX,
  stepIdFor,
  stepIdMap,
  WORKFLOW_ID_PREFIX,
  workflowIdFor,
} from "../src/create-function.js";
import { eventType } from "../src/events/event-type.js";
import type { UnwdkFunction } from "../src/types.js";

beforeEach(() => {
  __clearRegistry();
});

describe("id helpers", () => {
  test("workflowIdFor composes the WDK-shaped id", () => {
    expect(workflowIdFor("hello")).toBe(`${WORKFLOW_ID_PREFIX}unwdk/hello`);
  });

  test("stepIdFor composes the WDK-shaped id", () => {
    expect(stepIdFor("bye")).toBe(`${STEP_ID_PREFIX}unwdk/module//bye`);
  });
});

describe("defineStep", () => {
  test("happy path returns a handle with the full stepId", () => {
    const h = defineStep("foo", async (x: number) => x + 1);
    expect(h.__unwdkStepId).toBe(stepIdFor("foo"));
  });

  test("empty id throws", () => {
    expect(() => defineStep("", async () => undefined)).toThrow(/non-empty string/);
  });

  test("non-string id throws", () => {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally wrong
    expect(() => defineStep(123 as any, async () => undefined)).toThrow(/non-empty string/);
  });

  test("duplicate id throws", () => {
    defineStep("dup", async () => 1);
    expect(() => defineStep("dup", async () => 2)).toThrow(/duplicate step id/);
  });

  test("maxRetries is attached to the step function", () => {
    const fn = async () => "ok";
    defineStep("retryable", fn, { maxRetries: 7 });
    expect((fn as unknown as { maxRetries?: number }).maxRetries).toBe(7);
  });

  test("no maxRetries option leaves the function untouched", () => {
    const fn = async () => "ok";
    defineStep("clean", fn);
    expect((fn as unknown as { maxRetries?: number }).maxRetries).toBeUndefined();
  });

  test("registered step appears in stepIdMap", () => {
    defineStep("mapped", async () => 1);
    const map = stepIdMap();
    expect(map.mapped).toBe(stepIdFor("mapped"));
  });
});

describe("createFunction", () => {
  test("missing id throws", () => {
    expect(() =>
      createFunction(
        // biome-ignore lint/suspicious/noExplicitAny: intentionally invalid
        { trigger: { event: eventType("e") } } as any,
        async () => undefined,
      ),
    ).toThrow(/options\.id is required/);
  });

  test("missing trigger throws", () => {
    expect(() =>
      // biome-ignore lint/suspicious/noExplicitAny: intentionally invalid
      createFunction({ id: "x" } as any, async () => undefined),
    ).toThrow(/options\.trigger is required/);
  });

  test("happy path registers the function and returns a tagged object", () => {
    const e = eventType("e");
    const fn = createFunction({ id: "fn", trigger: { event: e } }, async () => 1);
    expect(fn.id).toBe("fn");
    expect(fn.name).toBe("fn");
    expect(fn.workflowId).toBe(workflowIdFor("fn"));
    expect(fn.trigger).toEqual({ event: e });
    expect(fn.__unwdk.handlerSrc).toContain("async");
  });

  test("opts.name overrides the display name", () => {
    const fn = createFunction(
      { id: "n", name: "pretty name", trigger: { event: eventType("e") } },
      async () => undefined,
    );
    expect(fn.name).toBe("pretty name");
  });

  test("duplicate function id throws", () => {
    const e = eventType("e");
    createFunction({ id: "dup", trigger: { event: e } }, async () => undefined);
    expect(() =>
      createFunction({ id: "dup", trigger: { event: e } }, async () => undefined),
    ).toThrow(/duplicate function id/);
  });
});

describe("registry helpers", () => {
  test("getUnwdkFunction returns undefined for unknown id", () => {
    expect(getUnwdkFunction("nope")).toBeUndefined();
  });

  test("listUnwdkFunctions returns all registered in insertion order", () => {
    const e = eventType("e");
    createFunction({ id: "a", trigger: { event: e } }, async () => undefined);
    createFunction({ id: "b", trigger: { event: e } }, async () => undefined);
    expect(listUnwdkFunctions().map((f) => f.id)).toEqual(["a", "b"]);
  });

  test("registerUnwdkFunction rejects duplicate id", () => {
    const fake: UnwdkFunction = {
      id: "same",
      name: "same",
      trigger: { cron: "0 0 * * *" },
      workflowId: workflowIdFor("same"),
      __unwdk: { handler: async () => undefined, opts: { id: "same", trigger: { cron: "0 0 * * *" } }, handlerSrc: "() => {}" },
    };
    registerUnwdkFunction(fake);
    expect(() => registerUnwdkFunction(fake)).toThrow(/duplicate function id/);
  });
});

describe("stepIdMap", () => {
  test("empty when no steps registered", () => {
    expect(stepIdMap()).toEqual({});
  });

  test("__clearRegistry resets both step + function maps", () => {
    defineStep("s", async () => 1);
    createFunction({ id: "fn", trigger: { event: eventType("e") } }, async () => undefined);
    __clearRegistry();
    expect(stepIdMap()).toEqual({});
    expect(listUnwdkFunctions()).toHaveLength(0);
  });
});

describe("buildWorkflowBundle", () => {
  test("emits the prelude, step-id map, and per-fn registrations", () => {
    const e = eventType("e");
    defineStep("greet", async (name: string) => `hi ${name}`);
    const fn = createFunction(
      { id: "greeter", trigger: { event: e } },
      async ({ step }) => step.run("greet", "ada"),
    );
    const bundle = buildWorkflowBundle([fn]);
    expect(bundle).toContain("globalThis.__private_workflows");
    expect(bundle).toContain('"greet":');
    expect(bundle).toContain(stepIdFor("greet"));
    expect(bundle).toContain(workflowIdFor("greeter"));
    expect(bundle).toContain("unwdkRegister_greeter");
    expect(bundle).toContain("unwdkWorkflow");
  });

  test("escapes hyphens in function ids when used as JS identifiers", () => {
    const fn = createFunction(
      { id: "has-hyphen", trigger: { event: eventType("e") } },
      async () => undefined,
    );
    const bundle = buildWorkflowBundle([fn]);
    // safeIdent replaces non-[A-Za-z0-9_] with underscore
    expect(bundle).toContain("unwdkRegister_has_hyphen");
  });

  test("bundle with zero functions still emits the prelude", () => {
    const bundle = buildWorkflowBundle([]);
    expect(bundle).toContain("__private_workflows");
    expect(bundle).toContain("__unwdk_build_step");
  });
});
