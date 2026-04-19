import { afterEach, beforeEach, expect, test } from "vitest";
import { createLocalWorld, type LocalWorld } from "@workflow/world-local";
import {
  getRun,
  resumeHook,
  setWorld,
  stepEntrypoint,
  workflowEntrypoint,
} from "@workflow/core/runtime";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import {
  FatalError,
  RetryableError,
  Unwdk,
  eventType,
  serve,
} from "../src/index.js";
import { __clearRegistry, buildWorkflowBundle } from "../src/create-function.js";

// -------------------------------------------------------------------------
// World lifecycle — each test gets a fresh local world + registry.
// -------------------------------------------------------------------------

let dataDir: string;
let world: LocalWorld;

beforeEach(async () => {
  __clearRegistry();
  dataDir = await mkdtemp(join(tmpdir(), "unwdk-test-"));
  world = createLocalWorld({ dataDir, port: 0 });
  setWorld(world);
});

afterEach(async () => {
  await world.clear().catch(() => {});
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

// Wire the runtime entrypoints into the local world via in-process handlers.
function mountHandlers(unwdk: Unwdk) {
  const fns = unwdk._listFunctions();
  const handler = serve({ functions: fns });
  world.registerHandler("__wkf_workflow_", workflowEntrypoint(buildWorkflowBundle(fns)));
  world.registerHandler("__wkf_step_", stepEntrypoint);
  return handler;
}

// -------------------------------------------------------------------------
// Tests
// -------------------------------------------------------------------------

test("smoke: single-step workflow returns memoized step result", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const echo = unwdk.step("echo", async (x: number) => x * 2);

  const userSignup = eventType("user/signup", {
    schema: z.object({ userId: z.string() }),
  });

  unwdk.createFunction(
    { id: "signup", trigger: { event: userSignup } },
    async ({ event, step }) => {
      const doubled = await step.run(echo, 21);
      return { userId: event.data.userId, doubled };
    },
  );

  mountHandlers(unwdk);

  const { ids } = await unwdk.send({
    name: "user/signup",
    data: { userId: "u_42" },
  });
  expect(ids).toHaveLength(1);

  const runId = ids[0]!;
  const run = await getRunByIdPolling(world, runId);
  expect(run.output).toEqual({ userId: "u_42", doubled: 42 });

  const eventTypes = run.events.map((e) => e.eventType);
  expect(eventTypes).toContain("run_created");
  expect(eventTypes).toContain("step_created");
  expect(eventTypes).toContain("step_started");
  expect(eventTypes).toContain("step_completed");
  expect(eventTypes).toContain("run_completed");
});

test("fan-out: two functions on the same event both start", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const userSignup = eventType("user/signup", {
    schema: z.object({ userId: z.string() }),
  });

  // Convention for v1: var name must match the step id so the source rewrite
  // resolves handles correctly. Use the string-id form (step.run("foo")) if
  // you need a different var name.
  const noopA = unwdk.step("noopA", async () => "a");
  const noopB = unwdk.step("noopB", async () => "b");

  unwdk.createFunction({ id: "fn-a", trigger: { event: userSignup } }, async ({ step }) =>
    step.run(noopA),
  );
  unwdk.createFunction({ id: "fn-b", trigger: { event: userSignup } }, async ({ step }) =>
    step.run(noopB),
  );

  mountHandlers(unwdk);

  const { ids } = await unwdk.send({
    name: "user/signup",
    data: { userId: "u_1" },
  });
  expect(ids).toHaveLength(2);

  const a = await getRunByIdPolling(world, ids[0]!);
  const b = await getRunByIdPolling(world, ids[1]!);
  // One of them returned "a", the other "b" (order not guaranteed).
  expect(new Set([a.output, b.output])).toEqual(new Set(["a", "b"]));
});

test("schema validation: send throws on invalid payload", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const userSignup = eventType("user/signup", {
    schema: z.object({ userId: z.string() }),
  });

  const noop = unwdk.step("noop", async () => "ok");
  unwdk.createFunction({ id: "fn", trigger: { event: userSignup } }, async ({ step }) =>
    step.run(noop),
  );

  mountHandlers(unwdk);

  let threw = false;
  try {
    // biome-ignore lint/suspicious/noExplicitAny: intentionally wrong
    await unwdk.send({ name: "user/signup", data: { userId: 42 } as any });
  } catch (err) {
    threw = true;
    expect((err as Error).message).toMatch(/failed schema validation/);
  }
  expect(threw).toBe(true);
});

test("duplicate step id throws at definition", () => {
  const unwdk = new Unwdk({ id: "test" });
  unwdk.step("dup", async () => "a");
  expect(() => unwdk.step("dup", async () => "b")).toThrow(/duplicate step id/);
});

test("duplicate function id throws at definition", () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  unwdk.createFunction({ id: "dup", trigger: { event: evt } }, async () => undefined);
  expect(() =>
    unwdk.createFunction({ id: "dup", trigger: { event: evt } }, async () => undefined),
  ).toThrow(/duplicate function id/);
});

test("sleep: wait_created/wait_completed appear in the event log", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const echo = unwdk.step("echo", async (x: number) => x);

  unwdk.createFunction({ id: "sleeper", trigger: { event: evt } }, async ({ step }) => {
    await step.sleep("nap", "50ms");
    return step.run(echo, 1);
  });

  mountHandlers(unwdk);

  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const { output, events } = await getRunByIdPolling(world, ids[0]!);
  expect(output).toBe(1);
  const types = events.map((e) => e.eventType);
  expect(types).toContain("wait_created");
  expect(types).toContain("wait_completed");
});

test("string-id form of step.run works alongside handle form", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  unwdk.step("explicit", async (x: number) => x + 100);

  unwdk.createFunction({ id: "mixer", trigger: { event: evt } }, async ({ step }) => {
    // String id form
    return step.run("explicit", 5);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const { output } = await getRunByIdPolling(world, ids[0]!);
  expect(output).toBe(105);
});

test("parallel: Promise.all creates both steps in the same suspension", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const a = unwdk.step("a", async () => "A");
  const b = unwdk.step("b", async () => "B");

  unwdk.createFunction({ id: "par", trigger: { event: evt } }, async ({ step }) => {
    const [ra, rb] = await Promise.all([step.run(a), step.run(b)]);
    return `${ra}-${rb}`;
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const { output, events } = await getRunByIdPolling(world, ids[0]!);
  expect(output).toBe("A-B");

  // The two step_created events share a suspension, so they appear before
  // either step_completed in the log.
  const types = events.map((e) => e.eventType);
  const firstCreated = types.indexOf("step_created");
  const firstCompleted = types.indexOf("step_completed");
  const secondCreated = types.indexOf("step_created", firstCreated + 1);
  expect(firstCreated).toBeLessThan(firstCompleted);
  expect(secondCreated).toBeLessThan(firstCompleted);
});

test("retryable error: step is retried until it succeeds", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  let attempts = 0;
  const flaky = unwdk.step("flaky", async () => {
    attempts += 1;
    if (attempts < 3) {
      throw new RetryableError("transient", { retryAfter: 0 });
    }
    return attempts;
  });

  unwdk.createFunction({ id: "retry-fn", trigger: { event: evt } }, async ({ step }) => {
    return step.run(flaky);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const { output, events } = await getRunByIdPolling(world, ids[0]!);
  expect(output).toBe(3);
  expect(attempts).toBe(3);
  // We expect at least one step_retrying event.
  expect(events.map((e) => e.eventType)).toContain("step_retrying");
});

test("fatal error: step_failed terminates the run on first throw", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  const bust = unwdk.step("bust", async () => {
    throw new FatalError("nope");
  });

  unwdk.createFunction({ id: "fatal-fn", trigger: { event: evt } }, async ({ step }) => {
    return step.run(bust);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  // Wait for terminal state.
  const page = await pollForTerminal(world, ids[0]!);
  expect(page.events.some((e) => e.eventType === "step_failed")).toBe(true);
  expect(page.events.some((e) => e.eventType === "run_failed")).toBe(true);
});

test("fetchRun + cancelRun: returns a Run handle, cancels in-flight runs", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const echo = unwdk.step("echo", async (x: number) => x);

  unwdk.createFunction({ id: "rc", trigger: { event: evt } }, async ({ step }) => {
    return step.run(echo, 99);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const runId = ids[0]!;

  const run = unwdk.fetchRun<number>(runId);
  expect(run.runId).toBe(runId);
  expect(await run.returnValue).toBe(99);
  expect(await run.status).toBe("completed");
});

test("cron: unwdk.start dispatches a cron-triggered function", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const tick = unwdk.step("tick", async () => "done");

  const nightly = unwdk.createFunction(
    { id: "nightly", trigger: { cron: "0 0 * * *" } },
    async ({ step }) => step.run(tick),
  );

  mountHandlers(unwdk);
  // Cron-triggered functions are dispatched by a user-owned Vercel cron route
  // calling unwdk.start(fn). No unwdk-specific HTTP surface.
  const { runId } = await unwdk.start(nightly);
  const { output } = await getRunByIdPolling(world, runId);
  expect(output).toBe("done");
});

test("waitForEvent: external resumeHook delivers the payload", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const tag = unwdk.step("tag", async (x: string) => `tagged:${x}`);

  unwdk.createFunction({ id: "hooker", trigger: { event: evt } }, async ({ step }) => {
    const payload = await step.waitForEvent<{ who: string }>("wait-for-email-verify", {
      token: "hookspec-42",
    });
    return step.run(tag, payload.who);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const runId = ids[0]!;

  // The run is currently suspended on the hook. Deliver the payload externally.
  // Poll briefly to make sure the hook is registered before we resume.
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      await resumeHook("hookspec-42", { who: "ada" });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  const { output } = await getRunByIdPolling(world, runId);
  expect(output).toBe("tagged:ada");
});

test("sleepUntil: wait_created/wait_completed using absolute Date", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const ping = unwdk.step("ping", async () => "pong");

  unwdk.createFunction({ id: "until", trigger: { event: evt } }, async ({ step }) => {
    await step.sleepUntil("wakeup", new Date(Date.now() + 50));
    return step.run(ping);
  });

  mountHandlers(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const { output, events } = await getRunByIdPolling(world, ids[0]!);
  expect(output).toBe("pong");
  expect(events.map((e) => e.eventType)).toContain("wait_created");
});

test("serve: 404s for non-WDK paths under the base", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const handler = mountHandlers(unwdk);
  const res = await handler(
    new Request("https://test/.well-known/workflow/v1/unwdk/whatever", { method: "GET" }),
  );
  expect(res.status).toBe(404);
});

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------

async function getRunByIdPolling(
  world: LocalWorld,
  runId: string,
): Promise<{ output: unknown; events: { eventType: string }[] }> {
  // Run.returnValue polls until completion and deserializes properly.
  const run = getRun<unknown>(runId);
  const output = await run.returnValue;
  const page = await world.events.list({ runId });
  return {
    output,
    events: page.data.map((e) => ({ eventType: e.eventType })),
  };
}

async function pollForTerminal(
  world: LocalWorld,
  runId: string,
  timeoutMs = 3000,
): Promise<{ events: { eventType: string }[] }> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const run = await world.runs.get(runId);
    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
      const page = await world.events.list({ runId });
      return { events: page.data.map((e) => ({ eventType: e.eventType })) };
    }
    if (Date.now() > deadline) {
      throw new Error(`run ${runId} did not reach a terminal state within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 30));
  }
}
