import { createLocalWorld, type LocalWorld } from "@workflow/world-local";
import { getRun, setWorld, stepEntrypoint, workflowEntrypoint } from "@workflow/core/runtime";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWorkflowBundle } from "./create-function.js";
import type { Unwdk } from "./client.js";
import type { EventPayload, UnwdkFunction } from "./types.js";

export interface TestHarness {
  /** Underlying local world — useful for direct event-log inspection. */
  readonly world: LocalWorld;

  /**
   * Dispatch an event via the client's `send()` and await completion of the
   * first matching run. Returns the return value, status, and event log.
   */
  send<T = unknown>(
    // biome-ignore lint/suspicious/noExplicitAny: payload is user-shaped
    payload: EventPayload<any>,
  ): Promise<{
    runId: string;
    status: "completed" | "failed" | "cancelled";
    output: T;
    events: readonly { eventType: string }[];
  }>;

  /**
   * Start a single function directly, skipping event-name matching.
   */
  start<T extends UnwdkFunction, R = unknown>(
    fn: T,
    eventData?: unknown,
  ): Promise<{
    runId: string;
    status: "completed" | "failed" | "cancelled";
    output: R;
    events: readonly { eventType: string }[];
  }>;

  /** Tear down the temp world and clean state. */
  close(): Promise<void>;
}

/**
 * Spin up an in-memory test harness for an Unwdk instance. No HTTP, no dev
 * server, no env. Just:
 *
 *   const t = await createTestHarness(unwdk);
 *   const { output } = await t.send({ name: "user/signup", data: { … } });
 *   expect(output).toBe(…);
 *   await t.close();
 */
export async function createTestHarness(
  // biome-ignore lint/suspicious/noExplicitAny: client generic
  unwdk: Unwdk<any>,
): Promise<TestHarness> {
  const dataDir = await mkdtemp(join(tmpdir(), "unwdk-test-"));
  const world = createLocalWorld({ dataDir, port: 0 });
  setWorld(world);

  const fns = unwdk._listFunctions();
  world.registerHandler("__wkf_workflow_", workflowEntrypoint(buildWorkflowBundle(fns)));
  world.registerHandler("__wkf_step_", stepEntrypoint);

  async function waitForRun(runId: string) {
    const run = getRun(runId);
    const output = await run.returnValue.catch(() => undefined);
    const page = await world.events.list({ runId });
    const meta = await world.runs.get(runId);
    return {
      runId,
      status: meta.status as "completed" | "failed" | "cancelled",
      // biome-ignore lint/suspicious/noExplicitAny: caller-typed
      output: output as any,
      events: page.data.map((e) => ({ eventType: e.eventType })),
    };
  }

  return {
    world,
    async send(payload) {
      const { ids } = await unwdk.send(payload);
      if (ids.length === 0) {
        throw new Error(
          `unwdk.send matched zero functions for event "${payload.name}". ` +
            `Did you register a createFunction with this trigger?`,
        );
      }
      return waitForRun(ids[0]!);
    },
    async start(fn, eventData) {
      const { runId } = await unwdk.start(fn, eventData);
      return waitForRun(runId);
    },
    async close() {
      await world.clear();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
