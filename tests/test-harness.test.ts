import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { eventType, Unwdk } from "../src/index.js";
import { __clearRegistry } from "../src/create-function.js";
import { createTestHarness, type TestHarness } from "../src/test.js";

let t: TestHarness | undefined;

beforeEach(() => {
  __clearRegistry();
  t = undefined;
});

afterEach(async () => {
  if (t) await t.close();
});

describe("createTestHarness", () => {
  test("exposes the underlying world for inspection", async () => {
    const unwdk = new Unwdk({ id: "th" });
    t = await createTestHarness(unwdk);
    expect(t.world).toBeDefined();
    expect(typeof t.world.clear).toBe("function");
  });

  test("send() runs the matched function to completion and returns the output", async () => {
    const unwdk = new Unwdk({ id: "th" });
    const evt = eventType("evt");
    const greet = unwdk.step("greet", async (name: string) => `hi ${name}`);
    unwdk.createFunction(
      { id: "welcome", trigger: { event: evt } },
      async ({ event, step }) =>
        step.run(greet, (event.data as { name: string }).name),
    );

    t = await createTestHarness(unwdk);
    const result = await t.send({ name: "evt", data: { name: "ada" } });
    expect(result.status).toBe("completed");
    expect(result.output).toBe("hi ada");
    expect(result.events.map((e) => e.eventType)).toContain("run_completed");
  });

  test("send() throws if no function matches the event name", async () => {
    const unwdk = new Unwdk({ id: "th" });
    t = await createTestHarness(unwdk);
    await expect(t.send({ name: "nobody-listens", data: undefined })).rejects.toThrow(
      /matched zero functions/,
    );
  });

  test("start() bypasses event-name matching", async () => {
    const unwdk = new Unwdk({ id: "th" });
    const tick = unwdk.step("tick", async () => 42);
    const fn = unwdk.createFunction(
      { id: "nightly", trigger: { cron: "0 0 * * *" } },
      async ({ step }) => step.run(tick),
    );
    t = await createTestHarness(unwdk);
    const result = await t.start(fn);
    expect(result.output).toBe(42);
  });

  test("close() tears down the world", async () => {
    const unwdk = new Unwdk({ id: "th" });
    t = await createTestHarness(unwdk);
    await t.close();
    t = undefined;
    // No assertion; the test passes if close() resolves without throwing.
  });
});
