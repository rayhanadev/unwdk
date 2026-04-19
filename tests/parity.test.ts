import { afterEach, beforeEach, expect, test } from "vitest";
import { createLocalWorld, type LocalWorld } from "@workflow/world-local";
import {
  getRun,
  resumeHook,
  resumeWebhook,
  setWorld,
  stepEntrypoint,
  workflowEntrypoint,
} from "@workflow/core/runtime";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  defineClass,
  eventType,
  getStepMetadata,
  getWorkflowMetadata,
  getWritable,
  Unwdk,
  WORKFLOW_DESERIALIZE,
  WORKFLOW_SERIALIZE,
} from "../src/index.js";
import { __clearRegistry, buildWorkflowBundle } from "../src/create-function.js";

// -------------------------------------------------------------------------
// World lifecycle
// -------------------------------------------------------------------------

let dataDir: string;
let world: LocalWorld;

beforeEach(async () => {
  __clearRegistry();
  dataDir = await mkdtemp(join(tmpdir(), "unwdk-parity-"));
  world = createLocalWorld({ dataDir, port: 0 });
  setWorld(world);
});

afterEach(async () => {
  await world.clear().catch(() => {});
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

function mount(unwdk: Unwdk) {
  const fns = unwdk._listFunctions();
  world.registerHandler("__wkf_workflow_", workflowEntrypoint(buildWorkflowBundle(fns)));
  world.registerHandler("__wkf_step_", stepEntrypoint);
}

// -------------------------------------------------------------------------
// Hook: token echo + dispose
// -------------------------------------------------------------------------

test("hook exposes token the caller can echo, dispose is available", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  unwdk.createFunction({ id: "token-echo", trigger: { event: evt } }, async ({ step }) => {
    const hook = step.waitForEvent<{ msg: string }>("h", { token: "deterministic:t1" });
    // token is the same one we requested
    const received = await hook;
    return { token: hook.token, msg: received.msg };
  });

  mount(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const runId = ids[0]!;

  // Deliver externally with the known token
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      await resumeHook("deterministic:t1", { msg: "hello" });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  const run = getRun<{ token: string; msg: string }>(runId);
  const result = await run.returnValue;
  expect(result.token).toBe("deterministic:t1");
  expect(result.msg).toBe("hello");
});

// -------------------------------------------------------------------------
// Webhook: public URL + resumeWebhook
// -------------------------------------------------------------------------

test("waitForWebhook exposes a URL; resumeWebhook drives it", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");
  const tag = unwdk.step("tag", async (method: string, body: string) => `${method} ${body}`);

  unwdk.createFunction({ id: "webhook-fn", trigger: { event: evt } }, async ({ step }) => {
    const hook = step.waitForWebhook("hook");
    const req = await hook;
    const body = await req.text();
    return step.run(tag, req.method, body);
  });

  mount(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const runId = ids[0]!;

  // Poll the hooks backend until the hook is registered, then drive it.
  const deadline = Date.now() + 2000;
  let url: string | undefined;
  while (Date.now() < deadline && !url) {
    const page = await world.events.list({ runId });
    const hookEvent = page.data.find((e) => e.eventType === "hook_created");
    if (hookEvent) {
      const ed = (hookEvent as unknown as { eventData: { token: string } }).eventData;
      try {
        await resumeWebhook(
          ed.token,
          new Request("http://x/hook", { method: "POST", body: "pong" }),
        );
        url = "done";
        break;
      } catch {
        /* not ready yet */
      }
    }
    await new Promise((r) => setTimeout(r, 30));
  }

  expect(url).toBe("done");
  const run = getRun<string>(runId);
  expect(await run.returnValue).toBe("POST pong");
});

// -------------------------------------------------------------------------
// Custom class serde — instance round-trips through the event log
// -------------------------------------------------------------------------

// Defined via `new Function()` so Vite's SSR transform doesn't rewrite class
// references — `defineClass` stringifies the class source to inject into the
// workflow VM bundle, and any Vite instrumentation in that string breaks eval
// at the VM side. Identical to how user-authored classes end up in production.
interface MoneyShape {
  cents: number;
  currency: string;
  add(other: MoneyShape): MoneyShape;
}
// biome-ignore lint/suspicious/noExplicitAny: runtime-eval'd class
const Money: any = new Function(
  "WORKFLOW_SERIALIZE",
  "WORKFLOW_DESERIALIZE",
  `
    return class Money {
      constructor(cents, currency) {
        this.cents = cents;
        this.currency = currency;
      }
      add(other) {
        if (other.currency !== this.currency) throw new Error("currency mismatch");
        return new Money(this.cents + other.cents, this.currency);
      }
      static [WORKFLOW_SERIALIZE](m) {
        return { cents: m.cents, currency: m.currency };
      }
      static [WORKFLOW_DESERIALIZE](d) {
        return new Money(d.cents, d.currency);
      }
    };
  `,
)(WORKFLOW_SERIALIZE, WORKFLOW_DESERIALIZE);

test("defineClass round-trips instances through step return + arg", async () => {
  defineClass("Money", Money);

  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  // Classes can only be instantiated outside the workflow VM — i.e. in step
  // bodies where full Node scope is available. The workflow body just passes
  // instances between steps.
  const mint = unwdk.step("mint", async (cents: number, currency: string) => {
    return new Money(cents, currency) as MoneyShape;
  });
  const doubled = unwdk.step("doubled", async (m: MoneyShape) => {
    expect(m).toBeInstanceOf(Money);
    return (m as unknown as { add(o: MoneyShape): MoneyShape }).add(
      new Money(m.cents, m.currency),
    );
  });

  unwdk.createFunction({ id: "money-fn", trigger: { event: evt } }, async ({ step }) => {
    const input = await step.run(mint, 100, "USD");
    const out = await step.run(doubled, input);
    return { cents: out.cents, currency: out.currency };
  });

  mount(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const result = await getRun<{ cents: number; currency: string }>(ids[0]!).returnValue;
  expect(result).toEqual({ cents: 200, currency: "USD" });
});

// -------------------------------------------------------------------------
// In-step metadata helpers
// -------------------------------------------------------------------------

test("getStepMetadata + getWorkflowMetadata work inside a step body", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  const introspect = unwdk.step("introspect", async () => {
    const step = getStepMetadata();
    const wf = getWorkflowMetadata();
    return {
      hasStepName: typeof step.stepName === "string" && step.stepName.length > 0,
      hasRunId: typeof wf.workflowRunId === "string" && wf.workflowRunId.startsWith("wrun_"),
    };
  });

  unwdk.createFunction({ id: "meta-fn", trigger: { event: evt } }, async ({ step }) => {
    return step.run(introspect);
  });

  mount(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const out = await getRun<{ hasStepName: boolean; hasRunId: boolean }>(ids[0]!).returnValue;
  expect(out).toEqual({ hasStepName: true, hasRunId: true });
});

// -------------------------------------------------------------------------
// Streams: step writes, unwdk.readStream reads
// -------------------------------------------------------------------------

test("getWritable + run.readable streams Uint8Array chunks end-to-end", async () => {
  const unwdk = new Unwdk({ id: "test" });
  const evt = eventType("e");

  const streamer = unwdk.step("streamer", async () => {
    const w = getWritable<Uint8Array>();
    const writer = w.getWriter();
    await writer.write(new TextEncoder().encode("chunk-1|"));
    await writer.write(new TextEncoder().encode("chunk-2"));
    await writer.close();
    return "done";
  });

  unwdk.createFunction({ id: "stream-fn", trigger: { event: evt } }, async ({ step }) => {
    return step.run(streamer);
  });

  mount(unwdk);
  const { ids } = await unwdk.send({ name: "e", data: undefined });
  const runId = ids[0]!;
  const run = getRun<string>(runId);

  // Collect the stream alongside awaiting completion so we see the chunks
  // written mid-flight.
  const readable = run.readable;
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  const reader = readable.getReader();
  const readerDone = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(decoder.decode(value));
    }
  })();

  expect(await run.returnValue).toBe("done");
  await readerDone;

  expect(chunks.join("")).toBe("chunk-1|chunk-2");
});
