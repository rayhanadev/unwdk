import {
  cancelRun as _cancelRun,
  getRun,
  getWorld,
  listStreams as _listStreams,
  readStream as _readStream,
  recreateRunFromExisting as _recreateRunFromExisting,
  reenqueueRun as _reenqueueRun,
  Run,
  start,
  wakeUpRun as _wakeUpRun,
  type RecreateRunOptions,
  type ReadStreamOptions,
  type StopSleepOptions,
  type StopSleepResult,
} from "@workflow/core/runtime";
import { validatePayload } from "./events/event-type.js";
import {
  createFunction,
  defineStep,
  getUnwdkFunction,
  listUnwdkFunctions,
} from "./create-function.js";
import { installBuiltins } from "./runtime/builtins.js";
import type {
  AnyEventType,
  CreateFunctionOptions,
  EventPayload,
  HandlerContext,
  InferTriggerEvent,
  StepHandle,
  Trigger,
  UnwdkFunction,
} from "./types.js";

export interface UnwdkOptions {
  /** Client id (used for logs/observability). */
  id: string;
}

/**
 * The Unwdk client. Holds the function registry and exposes the ergonomic
 * façade: `createFunction`, `step`, `send`, `start`.
 */
// biome-ignore lint/suspicious/noExplicitAny: default wide union
export class Unwdk<Events extends AnyEventType = any> {
  readonly id: string;

  constructor(opts: UnwdkOptions) {
    if (!opts?.id) throw new TypeError("new Unwdk: options.id is required");
    this.id = opts.id;
    // Register WDK's Request.prototype.{text,json,arrayBuffer} built-in step
    // implementations, which normally the compiler inlines per-module. Idempotent.
    installBuiltins();
  }

  /**
   * Register a module-level step. Returns a `StepHandle` to use with `step.run`.
   *
   * Pass `{ maxRetries }` to override the platform default on transient errors
   * (FatalError always terminates the step regardless).
   */
  step<Args extends readonly unknown[], Result>(
    id: string,
    fn: (...args: Args) => Promise<Result>,
    opts?: { maxRetries?: number },
  ): StepHandle<Args, Result> {
    return defineStep(id, fn, opts);
  }

  /**
   * Register a function. Pass a typed event from `eventType(...)` as the
   * trigger to get `ctx.event.data` inferred in the handler.
   */
  createFunction<
    T extends Trigger<Events>,
    E extends AnyEventType | undefined = InferTriggerEvent<T> extends AnyEventType
      ? InferTriggerEvent<T>
      : undefined,
    R = unknown,
  >(
    opts: CreateFunctionOptions<T>,
    handler: (ctx: HandlerContext<E extends AnyEventType ? E : AnyEventType>) => Promise<R>,
  ): UnwdkFunction<T, R> {
    return createFunction<T, E, R>(opts, handler);
  }

  /**
   * Emit one or more events. In-process dispatch: finds every function whose
   * trigger matches and calls `runtime.start()` on each. Event payloads are
   * validated against the trigger's schema (if any) before the run starts.
   *
   * For cross-deployment / external callers, expose your own API route that
   * forwards into this method — unwdk does not add HTTP routes beyond WDK's.
   */
  async send(payload: EventPayload<Events> | EventPayload<Events>[]): Promise<{ ids: string[] }> {
    const payloads = Array.isArray(payload) ? payload : [payload];
    const ids: string[] = [];

    for (const p of payloads) {
      const matches = listUnwdkFunctions().filter(
        (fn) =>
          "event" in fn.trigger &&
          fn.trigger.event &&
          (fn.trigger.event as AnyEventType).name === p.name,
      );

      for (const fn of matches) {
        // Validate against the event's schema if present.
        const evtType =
          "event" in fn.trigger ? (fn.trigger.event as AnyEventType | undefined) : undefined;
        const result = await validatePayload(evtType?.schema, p.data);
        if (!result.ok) {
          const msg = result.issues
            .map((i) => {
              const path = i.path
                ?.map((p) => (typeof p === "object" && "key" in p ? String(p.key) : String(p)))
                .join(".");
              return `${path || "<root>"}: ${i.message}`;
            })
            .join("; ");
          throw new TypeError(`unwdk.send: event "${p.name}" failed schema validation — ${msg}`);
        }

        const eventObj = {
          name: p.name,
          data: result.data,
          id: p.id ?? cryptoRandomId(),
          ts: p.ts ?? Date.now(),
        };

        const run = await start({ workflowId: fn.workflowId } as never, [eventObj]);
        ids.push(run.runId);
      }
    }

    return { ids };
  }

  /**
   * Low-level: start a specific function's workflow by reference.
   */
  async start<T extends Trigger, R>(
    fn: UnwdkFunction<T, R>,
    eventData?: unknown,
  ): Promise<{ runId: string }> {
    const eventName =
      "event" in fn.trigger ? (fn.trigger.event as AnyEventType).name : "__unwdk_cron";
    const eventObj = {
      name: eventName,
      data: eventData ?? undefined,
      id: cryptoRandomId(),
      ts: Date.now(),
    };
    const run = await start({ workflowId: fn.workflowId } as never, [eventObj]);
    return { runId: run.runId };
  }

  /**
   * Return a `Run` handle for an existing workflow run. Use `run.returnValue`
   * to await the result, `run.status` to poll, etc. This is a direct
   * re-export of `@workflow/core/runtime.getRun` for convenience.
   */
  fetchRun<T = unknown>(runId: string): Run<T> {
    return getRun<T>(runId);
  }

  /**
   * Cancel a workflow run. Resolves when the run reaches a cancelled state.
   */
  async cancelRun(runId: string): Promise<void> {
    await _cancelRun(getWorld(), runId);
  }

  /**
   * Interrupt pending `step.sleep` / `step.sleepUntil` calls so the workflow
   * resumes immediately. Pass `correlationIds` to target specific sleeps.
   */
  async wakeUpRun(runId: string, opts?: StopSleepOptions): Promise<StopSleepResult> {
    return _wakeUpRun(getWorld(), runId, opts);
  }

  /**
   * Re-enqueue a workflow run that's been left in a stalled state — useful as
   * an operational escape hatch when a run's queue message was lost.
   */
  async reenqueueRun(runId: string): Promise<void> {
    await _reenqueueRun(getWorld(), runId);
  }

  /**
   * Create a new run by replaying an existing one's input. Returns the new runId.
   */
  async recreateRun(runId: string, opts?: RecreateRunOptions): Promise<string> {
    return _recreateRunFromExisting(getWorld(), runId, opts);
  }

  /**
   * List every stream id emitted by the given run (see `step.getWritable`).
   */
  async listStreams(runId: string): Promise<string[]> {
    return _listStreams(getWorld(), runId);
  }

  /**
   * Read a stream by id, returning a `ReadableStream<Uint8Array>`.
   */
  async readStream(
    streamId: string,
    opts?: ReadStreamOptions,
  ): Promise<ReadableStream<Uint8Array>> {
    return _readStream(getWorld(), streamId, opts);
  }

  /** @internal — exposed for tests / serve handler */
  _resolveFunction(id: string): UnwdkFunction | undefined {
    return getUnwdkFunction(id);
  }

  /** @internal */
  _listFunctions(): readonly UnwdkFunction[] {
    return listUnwdkFunctions();
  }
}

function cryptoRandomId(): string {
  // Lightweight, no crypto imports — sufficient for event idempotency keys.
  return `evt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
